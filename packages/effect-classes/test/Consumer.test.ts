import { describe, expect, test } from "bun:test"
import { Context, Effect, Layer, Ref, Schedule, Schema, type Scope } from "effect"
import { Consumer } from "../src/index.js"

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false

class Boom extends Schema.TaggedError<Boom>()("Boom", {}) {}

class Sql extends Context.Service<Sql, { query(sql: string): Effect.Effect<ReadonlyArray<string>> }>()("test/Sql") {}
class Cache extends Context.Service<Cache, { get(key: string): string }>()("test/Cache") {}
class Clock extends Context.Service<Clock, { now(): number }>()("test/Clock") {}
class Log extends Context.Service<Log, { lines: Array<string> }>()("test/Log") {}

const SqlLive = Layer.succeed(Sql, { query: (sql) => Effect.succeed([`row for ${sql}`]) })
const CacheLive = Layer.succeed(Cache, { get: (key) => `cached:${key}` })
const ClockLive = Layer.succeed(Clock, { now: () => 42 })

const run = <A, E>(effect: Effect.Effect<A, E, Sql | Cache | Clock | Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect).pipe(Effect.provide(Layer.mergeAll(SqlLive, CacheLive, ClockLive))))

// ---------------------------------------------------------------------------
// Captures
// ---------------------------------------------------------------------------

class UserRepoImpl extends Consumer.uses({ sql: Sql, hits: Ref.make(0) }) {
  readonly findById = Effect.fn("UserRepo.findById")({ self: this }, function*(id: string) {
    yield* Ref.update(this.hits, (n) => n + 1)
    const rows = yield* this.sql.query(id)
    return this.format(rows)
  })

  private format(rows: ReadonlyArray<string>) {
    return rows.join(",")
  }
}

class UserRepo extends Context.Service<UserRepo, Consumer.Public<UserRepoImpl>>()("test/UserRepo") {}

describe("uses", () => {
  test("captures services and effects as fields", async () => {
    const repo = await run(UserRepoImpl.make())
    expect(await Effect.runPromise(repo.findById("1"))).toBe("row for 1")
    expect(await Effect.runPromise(Ref.get(repo.hits))).toBe(1)
  })

  test("methods survive destructuring", async () => {
    const { findById } = await run(UserRepoImpl.make())
    expect(await Effect.runPromise(findById("2"))).toBe("row for 2")
  })

  test("captured fields are readonly at runtime", async () => {
    const repo = await run(UserRepoImpl.make())
    expect(() => {
      ;(repo as any).sql = null
    }).toThrow()
    expect(() => {
      delete (repo as any).sql
    }).toThrow()
  })

  test("works as a layer", async () => {
    const program = Effect.gen(function*() {
      const repo = yield* UserRepo
      return yield* repo.findById("3")
    }).pipe(Effect.provide(Layer.effect(UserRepo, UserRepoImpl.make()).pipe(Layer.provide(SqlLive))))
    expect(await Effect.runPromise(program)).toBe("row for 3")
  })

  test("a failing capture fails make", async () => {
    class Failing extends Consumer.uses({ broken: Effect.fail(new Boom()) }) {}
    const error = await run(Effect.flip(Failing.make()))
    expect(error._tag).toBe("Boom")
  })

  test("constructor injection without layers", async () => {
    const hits = await Effect.runPromise(Ref.make(0))
    const repo = new UserRepoImpl({ sql: { query: () => Effect.succeed(["fake"]) }, hits })
    expect(await Effect.runPromise(repo.findById("x"))).toBe("fake")
  })
})

// type-level checks for uses
const _repoMake = UserRepoImpl.make()
export const _usesMake: Equals<typeof _repoMake, Effect.Effect<UserRepoImpl, never, Sql>> = true
export const _usesShape: Equals<keyof UserRepo["Service"], "findById"> = true
export const _usesReadonly = (repo: UserRepoImpl) => {
  // @ts-expect-error captured fields are readonly
  repo.sql = undefined as never
}

// ---------------------------------------------------------------------------
// Subclassing and with()
// ---------------------------------------------------------------------------

class Base extends Consumer.uses({ sql: Sql }) {
  static readonly label: string = "base"
  static readonly describe = function <T extends { label: string }>(this: T) {
    return `I am ${this.label}`
  }
  readonly a = () => "a"
}

class Child extends Base.with({ cache: Cache, counter: Ref.make(0) }) {
  static override readonly label = "child"
  readonly c = () => `${this.cache.get("k")} ${this.a()}`
}

class GrandChild extends Child.with({ clock: Clock }) {
  readonly d = () => this.clock.now()
}

abstract class AbstractBase extends Consumer.uses({ sql: Sql }) {
  abstract readonly name: string
  static readonly tag = "abstract"
}

class Concrete extends AbstractBase.with({ clock: Clock }) {
  readonly name = "concrete"
}

describe("subclassing", () => {
  test("make builds the class it is called on", async () => {
    class Plain extends Base {
      readonly b = () => "b"
    }
    const plain = await run(Plain.make())
    expect(plain).toBeInstanceOf(Plain)
    expect(plain.b()).toBe("b")
  })

  test("with adds captures on top of the parent's", async () => {
    const child = await run(Child.make())
    expect(child).toBeInstanceOf(Child)
    expect(child).toBeInstanceOf(Base)
    expect(child.c()).toBe("cached:k a")
    expect(Object.keys(child)).toEqual(["sql", "cache", "counter", "a", "c"])
  })

  test("with chains", async () => {
    const grandChild = await run(GrandChild.make())
    expect(grandChild.d()).toBe(42)
    expect(grandChild.c()).toBe("cached:k a")
  })

  test("with keeps the parent's statics", () => {
    expect(Child.label).toBe("child")
    expect(Child.describe()).toBe("I am child")
    expect(Concrete.tag).toBe("abstract")
  })

  test("with rejects names already captured", () => {
    expect(() => (Child as any).with({ sql: Clock })).toThrow("Already captured")
  })
})

// type-level checks for subclassing
const _childMake = Child.make()
const _grandChildMake = GrandChild.make()
const _concreteMake = Concrete.make()
export const _withMake: Equals<typeof _childMake, Effect.Effect<Child, never, Sql | Cache>> = true
export const _withChain: Equals<typeof _grandChildMake, Effect.Effect<GrandChild, never, Sql | Cache | Clock>> = true
export const _withAbstract: Equals<typeof _concreteMake, Effect.Effect<Concrete, never, Sql | Clock>> = true
export const _withShape: Equals<keyof Consumer.Public<GrandChild>, "a" | "c" | "d"> = true
export const _withStatics: [string, string] = [Child.label, Child.describe()]
export const _withTypeErrors = () => {
  // @ts-expect-error name already captured two levels up
  void Child.with({ sql: Clock })
  // @ts-expect-error an abstract class cannot be made
  void AbstractBase.make()
}

// ---------------------------------------------------------------------------
// Init hook
// ---------------------------------------------------------------------------

const lines: Array<string> = []
const LogLive = Layer.succeed(Log, { lines })

class Hooked extends Consumer.uses({ sql: Sql, ticks: Ref.make(0) }) {
  [Consumer.init]() {
    return Effect.gen({ self: this }, function*() {
      const log = yield* Log
      log.lines.push(`init, sql: ${typeof this.sql.query}`)
      yield* Effect.forkScoped(Effect.repeat(Ref.update(this.ticks, (n) => n + 1), Schedule.spaced("2 millis")))
      yield* Effect.addFinalizer(() => Effect.sync(() => log.lines.push("finalizer")))
    })
  }

  readonly a = () => "a"
}

class HookedChild extends Hooked.with({ cache: Cache }) {
  override [Consumer.init]() {
    return Effect.andThen(
      super[Consumer.init](),
      Effect.gen({ self: this }, function*() {
        const log = yield* Log
        log.lines.push(`child init, ${this.cache.get("k")}`)
      })
    )
  }
}

class FailingInit extends Consumer.uses({ sql: Sql }) {
  [Consumer.init]() {
    return Effect.fail(new Boom())
  }
}

class FieldHook extends Consumer.uses({ sql: Sql }) {
  [Consumer.init] = Effect.fn("FieldHook.init")({ self: this }, function*() {
    const log = yield* Log
    log.lines.push("field init")
  })
}

const runLogged = <A, E>(effect: Effect.Effect<A, E, Sql | Cache | Clock | Log | Scope.Scope>) =>
  run(effect.pipe(Effect.provide(LogLive)))

describe("init", () => {
  test("runs after construction, parent first through super", async () => {
    lines.length = 0
    await runLogged(HookedChild.make())
    expect(lines).toEqual(["init, sql: function", "child init, cached:k", "finalizer"])
  })

  test("is tied to the layer's scope", async () => {
    lines.length = 0
    class HookedService extends Context.Service<HookedService, Consumer.Public<Hooked>>()("test/Hooked") {}
    const program = Effect.gen(function*() {
      const svc = yield* HookedService
      lines.push(`using ${svc.a()}`)
    }).pipe(Effect.provide(Layer.effect(HookedService, Hooked.make()).pipe(Layer.provide([SqlLive, LogLive]))))
    await Effect.runPromise(program)
    expect(lines).toEqual(["init, sql: function", "using a", "finalizer"])
  })

  test("background fibers stop when the scope closes", async () => {
    const ticks = await runLogged(
      Effect.gen(function*() {
        const hooked = yield* Hooked.make()
        yield* Effect.sleep("20 millis")
        return hooked.ticks
      })
    )
    const before = await Effect.runPromise(Ref.get(ticks))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(before).toBeGreaterThan(0)
    expect(await Effect.runPromise(Ref.get(ticks))).toBe(before)
  })

  test("runs once per instance", async () => {
    lines.length = 0
    await runLogged(
      Effect.gen(function*() {
        const hooked = yield* Hooked.make()
        yield* hooked[Consumer.init]()
        yield* hooked[Consumer.init]()
        expect(() => {
          ;(hooked as any)[Consumer.init] = () => Effect.void
        }).toThrow()
      })
    )
    expect(lines).toEqual(["init, sql: function", "finalizer"])
  })

  test("a failing hook fails make", async () => {
    const error = await run(Effect.flip(FailingInit.make()))
    expect(error._tag).toBe("Boom")
  })

  test("can be declared as a field", async () => {
    lines.length = 0
    await runLogged(FieldHook.make())
    expect(lines).toEqual(["field init"])
  })
})

// type-level checks for init
const _hookedMake = Hooked.make()
const _hookedChildMake = HookedChild.make()
const _failingMake = FailingInit.make()
export const _initMake: Equals<typeof _hookedMake, Effect.Effect<Hooked, never, Sql | Log | Scope.Scope>> = true
export const _initChild: Equals<typeof _hookedChildMake, Effect.Effect<HookedChild, never, Sql | Cache | Log | Scope.Scope>> =
  true
export const _initError: Equals<typeof _failingMake, Effect.Effect<FailingInit, Boom, Sql>> = true
export const _initShape: Equals<keyof Consumer.Public<HookedChild>, "a"> = true
class HookedService extends Context.Service<HookedService, Consumer.Public<Hooked>>()("test/HookedTypes") {}
const _hookedLayer = Layer.effect(HookedService, Hooked.make())
export const _initLayer: Equals<typeof _hookedLayer, Layer.Layer<HookedService, never, Sql | Log>> = true
