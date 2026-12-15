/**
 * Write Effect service implementations as classes.
 *
 * ```ts
 * import { Consumer } from "effect-classes"
 *
 * class UserRepoImpl extends Consumer.uses({ sql: Sql, hits: Ref.make(0) }) {
 *   readonly findById = Effect.fn("UserRepo.findById")({ self: this }, function*(id: string) {
 *     yield* Ref.update(this.hits, (n) => n + 1)
 *     return yield* this.sql.query(`...`)
 *   })
 * }
 *
 * class UserRepo extends Context.Service<UserRepo, Consumer.Public<UserRepoImpl>>()("app/UserRepo") {}
 *
 * const UserRepoLive = Layer.effect(UserRepo, UserRepoImpl.make())
 * ```
 *
 * @module
 */
import { Context, Effect } from "effect"

// ---------------------------------------------------------------------------
// Specs
// ---------------------------------------------------------------------------

/** Anything a consumer can capture: a service key, or any Effect (a resource, a Ref, a Config...). */
export type Capturable = Context.Service.Any | Effect.Effect<any, any, any>

/** What `uses` and `with` take: field name to captured service or effect. */
export type Spec = Record<string, Capturable>

type Resolved<T> = T extends Context.Key<infer _I, infer S> ? S
  : T extends Effect.Effect<infer A, infer _E, infer _R> ? A
  : never
type ErrorOf<T> = T extends Context.Key<any, any> ? never
  : T extends Effect.Effect<infer _A, infer E, infer _R> ? E
  : never
type RequirementOf<T> = T extends Context.Key<infer I, any> ? I
  : T extends Effect.Effect<infer _A, infer _E, infer R> ? R
  : never

/** The instance fields a spec produces: one readonly field per captured value. */
export type Fields<S> = { readonly [K in keyof S]: Resolved<S[K]> }

/** Rejects extra captures whose names are already taken by the parent's. */
type NoOverlap<S, S2> = S2 & { readonly [K in keyof S & keyof S2]: never }

/**
 * Key recording which instance fields are captured, so `Public<T>` can remove them.
 * It is only ever used in types: no instance carries it. It is exported (and a real
 * symbol) because declaration emit for consumer classes has to be able to name it.
 * Its type is an object with one key per capture, so the records of a class and of
 * its `.with(...)` subclass merge when intersected (a union of keys would narrow instead).
 */
export const CapturedKeys: unique symbol = Symbol.for("Consumer/CapturedKeys")
export type CapturedKeys = typeof CapturedKeys
export type CapturedKeysOf<S> = { readonly [CapturedKeys]?: { readonly [K in keyof S]: true } }

// ---------------------------------------------------------------------------
// Init hook
// ---------------------------------------------------------------------------

/**
 * Key of the optional setup hook. A consumer class may define a method under it,
 * returning an Effect; `make` runs it on the new instance before returning it:
 *
 * ```ts
 * class Impl extends Consumer.uses({ sql: Sql }) {
 *   [Consumer.init]() {
 *     return Effect.gen({ self: this }, function*() {
 *       yield* Effect.forkScoped(this.refreshLoop())
 *       yield* Effect.addFinalizer(() => Effect.log("closed"))
 *     })
 *   }
 * }
 * ```
 *
 * - Its errors and requirements are added to `make()`'s type. Effects that need a
 *   `Scope` (forkScoped, addFinalizer, acquireRelease) work, and `Layer.effect`
 *   provides that scope: the layer's lifetime.
 * - Define it as a method, not a field, so a subclass can extend it:
 *   `override [Consumer.init]() { return Effect.andThen(super[Consumer.init](), ...) }`.
 * - Keep it public (no `protected`/`private`): TypeScript can't see a non-public
 *   member's type from `make`, so its errors and requirements would go untracked.
 *   `Public<T>` already leaves it out of the service shape.
 * - It runs once per instance. After `make`, calling it again replays the first
 *   run's outcome instead of running the setup again.
 */
export const init: unique symbol = Symbol.for("Consumer/init")
export type init = typeof init

type InitError<T> = T extends { [init](): Effect.Effect<any, infer E, any> } ? E : never
type InitRequirement<T> = T extends { [init](): Effect.Effect<any, any, infer R> } ? R : never

// ---------------------------------------------------------------------------
// Class
// ---------------------------------------------------------------------------

/**
 * What `uses(spec)` and `.with(spec)` return: a base class whose instances have one
 * readonly field per captured value, on top of instance type `I`.
 */
export interface Class<S, E, R, I = Fields<S> & CapturedKeysOf<S>> {
  new(fields: Fields<S>): I

  /**
   * Resolves the captured values, builds an instance of the class `make` is called
   * on, and runs its `[Consumer.init]` hook if it has one.
   */
  make<T>(this: new(fields: Fields<S>) => T): Effect.Effect<T, E | InitError<T>, R | InitRequirement<T>>

  /**
   * Returns a subclass of the class `with` is called on, capturing more values.
   * Its `make` resolves the parent's captures and the new ones. The parent's
   * other statics are kept, in the types as well as at runtime.
   */
  with<Self extends abstract new(fields: Fields<S>) => any, const S2 extends Spec>(
    this: Self,
    spec: NoOverlap<S, S2>
  ): WithResult<Self, S & S2, E | ErrorOf<S2[keyof S2]>, R | RequirementOf<S2[keyof S2]>, Fields<S2> & CapturedKeysOf<S2>>
}

/** The statics a `.with(...)` subclass redefines; all of the parent's other statics carry over. */
type RedefinedStatics = "prototype" | "make" | "with"

type WithResult<Self extends abstract new(...args: any) => any, S, E, R, Added> =
  & Class<S, E, R, InstanceType<Self> & Added>
  & Omit<Self, RedefinedStatics>

/**
 * The service shape of a consumer class: its public members, minus the captured
 * fields and the init hook. (keyof already skips private and protected members.)
 */
export type Public<T> = {
  readonly [K in Exclude<keyof T, CapturedKeys | init | keyof NonNullable<T[CapturedKeys & keyof T]>>]: T[K]
}

// ---------------------------------------------------------------------------
// Runtime
// ---------------------------------------------------------------------------

/** Runtime storage of a class's full spec, inherited by subclasses through the static prototype chain. */
const SpecKey = Symbol.for("Consumer/spec")

type AnyClass = (new(fields: Record<string, unknown>) => object) & { [SpecKey]: Spec }

const resolve = (spec: Spec) =>
  Effect.all(
    Object.fromEntries(
      Object.entries(spec).map(([k, v]) => [k, Context.isKey(v) ? Effect.service(v) : v])
    ) as Record<string, Effect.Effect<any, any, any>>
  )

// `make` and `with` are plain functions installed as statics: `this` is whichever
// class they are called on (a subclass, not Root), which is the whole point.

function make(this: AnyClass) {
  return Effect.flatMap(resolve(this[SpecKey]), (fields) => {
    const instance = new this(fields) as { [init]?: () => Effect.Effect<unknown, unknown, unknown> }
    const hook = instance[init]
    if (typeof hook !== "function") return Effect.succeed(instance)
    return Effect.gen(function*() {
      // Run the hook once, then shadow it on the instance with a read-only property
      // that replays the same outcome: calling it again never re-runs the setup (no
      // second fiber, no second finalizer). The prototype method is untouched, so
      // `super[Consumer.init]()` chains still work during that first run.
      const once = yield* Effect.cached(hook.call(instance))
      Object.defineProperty(instance, init, {
        value: () => once,
        writable: false,
        enumerable: false,
        configurable: false
      })
      yield* once
      return instance
    })
  })
}

function with_(this: AnyClass, extra: Spec) {
  const overlap = Object.keys(extra).filter((k) => k in this[SpecKey])
  if (overlap.length > 0) {
    throw new Error(`Already captured by ${this.name || "the parent class"}: ${overlap.join(", ")}`)
  }
  const merged = { ...this[SpecKey], ...extra }
  return class extends this {
    static override [SpecKey] = merged
  }
}

class Root {
  static [SpecKey]: Spec = {}
  static make = make
  static with = with_

  constructor(fields: Record<string, unknown>) {
    // Runs before the subclass's field initializers, so they can already use this.sql etc.
    // Non-writable and non-configurable: readonly at runtime too, not just in the types.
    for (const [key, value] of Object.entries(fields)) {
      Object.defineProperty(this, key, { value, writable: false, enumerable: true, configurable: false })
    }
  }
}

// ---------------------------------------------------------------------------
// Constructors
// ---------------------------------------------------------------------------

/**
 * Creates a consumer base class: `class Impl extends Consumer.uses({ ... }) {}` gets
 * - one readonly field per captured service or effect, typed from what it resolves to (`this.sql`)
 * - `static make`, an Effect that resolves them and builds the instance,
 *   with errors and requirements inferred from what was captured
 * - `static with`, to derive a subclass that captures more: `class B extends A.with({ ... }) {}`
 */
export const uses = <const S extends Spec>(
  spec: S
): Class<S, ErrorOf<S[keyof S]>, RequirementOf<S[keyof S]>> => (Root as any).with(spec)
