// biome-ignore-all lint/complexity/noArguments: Pipeable.pipeArguments takes IArguments
// biome-ignore-all lint/complexity/noThisInStatic: static `this` must be the subclass, not Root
// biome-ignore-all lint/complexity/noBannedTypes: `{}` is the empty spec: no captures
import { Effect, Pipeable, Predicate } from "effect"
import * as Hook from "./Hook.js"


export const ClassTypeId: unique symbol = Symbol.for("@effect-class/Class/Class")
export type ClassTypeId = typeof ClassTypeId

export const spec: unique symbol = Symbol.for("@effect-class/Class/spec")
export type spec = typeof spec

/**
 * Override this getter to run an effect before `make` yields the new instance.
 *
 * @example
 * ```ts
 * class Server extends Class.of() {
 *     override get [Class.init]() {
 *         return Hook.make(Effect.log("Server created"))
 *     }
 * }
 * ```
 */
export const init: unique symbol = Symbol.for("@effect-class/Class/init")
export type init = typeof init


/** A constructor with field specification `S` and instance type `I`. */
export interface Class<S, I>
extends Pipeable.Pipeable {
    readonly [ClassTypeId]: ClassTypeId
    readonly [spec]: S
    /** Constructs an instance from resolved fields, skipping the init hook. */
    new(fields: Class.Fields<S>): I

    /** Resolves fields, constructs the instance, and runs its init hook once. */
    make<Self extends new(fields: Class.Fields<S>) => I>(
        this: Self,
        ...args: Class.Args<S>
    ): Effect.Effect<
        InstanceType<Self>,
        Class.SpecError<S> | Class.InitError<InstanceType<Self>>,
        Class.SpecServices<S> | Class.InitServices<InstanceType<Self>>
    >

    /**
     * Creates a subclass with the same fields.
     *
     * @example
     * ```ts
     * class Server extends Class.of({ port: Effect.succeed(8080) }) {}
     *
     * class LocalServer extends Server.extend() {
     *     readonly url = `http://localhost:${this.port}`
     * }
     * ```
     */
    extend<Self extends abstract new(fields: Class.Fields<S>) => any>(
        this: Self,
        spec?: undefined,
    ): Class.extend.Result<Self, Class.extend.Merge<S, {}>, Class.Fields<{}>>
    /**
     * Creates a subclass that adds fields or narrows inherited ones.
     *
     * @example
     * ```ts
     * class Server extends Class.of({ port: Effect.succeed(8080) }) {}
     *
     * class WebServer extends Server.extend({ host: Effect.succeed("localhost") }) {
     *     readonly url = `http://${this.host}:${this.port}`
     * }
     * ```
     *
     * @example
     * Use the same `make` argument in both classes.
     * ```ts
     * class Server extends Class.of((url: URL) => ({
     *     host: Effect.succeed(url.host),
     * })) {}
     *
     * class Endpoint extends Server.extend((url: URL) => ({
     *     path: Effect.succeed(url.pathname),
     * })) {}
     *
     * const api = Effect.runSync(Endpoint.make(new URL("https://example.com/api")))
     * console.log(api.host, api.path) // example.com /api
     * ```
     *
     * @example
     * Narrow an inherited field to a single protocol.
     * ```ts
     * class Server extends Class.of({
     *     protocol: Effect.succeed<"http" | "https">("http"),
     * }) {}
     *
     * class SecureServer extends Server.extend({
     *     protocol: Effect.succeed("https" as const),
     * }) {}
     *
     * const server = Effect.runSync(SecureServer.make())
     * const protocol: "https" = server.protocol
     * ```
     *
     * @example
     * Add two fields that share a request counter.
     * ```ts
     * class Server extends Class.of({ port: Effect.succeed(8080) }) {}
     *
     * class MeteredServer extends Server.extend(Effect.gen(function*() {
     *     const requests = yield* Ref.make(0)
     *     return {
     *         recordRequest: Ref.update(requests, n => n + 1),
     *         requestCount: Ref.get(requests),
     *     }
     * })) {}
     *
     * const server = Effect.runSync(MeteredServer.make())
     * Effect.runSync(server.recordRequest)
     * console.log(server.port, Effect.runSync(server.requestCount)) // 8080 1
     * ```
     */
    extend<Self extends abstract new(fields: Class.Fields<S>) => any, const S2 extends Class.AnySpec>(
        this: Self,
        spec: Class.extend.Compatible<S, S2>,
    ): Class.extend.Result<Self, Class.extend.Merge<S, S2>, Class.Fields<S2>>
}

/** A pipeable instance with readonly fields and an init hook. */
export type Instance<S, E, R> =
    & Pipeable.Pipeable
    & Class.Fields<S>
    & { get [init](): Hook.Hook<E, R> }

export declare namespace Class {
    /** A record of effects, one per field. */
    export type AnyRecordSource = Record<string | number | symbol, Effect.Effect<any, any, any>>
    /** A single effect that produces all fields. */
    export type AnyEffectSource = Effect.Effect<Record<string | number | symbol, any>, any, any>
    /** A record of effects or an effect that produces a record. */
    export type AnySource = AnyRecordSource | AnyEffectSource
    /** A field source or a function that builds one from `make` arguments. */
    export type AnySpec = AnySource | ((...args: any[]) => AnySource)

    /** The field source returned by a spec function, or the source itself. */
    export type Source<S> = S extends (...args: any[]) => infer R ? R : S
    /** The union of effects in a field source. */
    export type SourceEffects<S> = S extends Effect.Effect<any, any, any> ? S : S[keyof S]
    /** Arguments accepted by `make` for this spec. */
    export type Args<S> = S extends (...args: infer A) => any ? A : []
    /** Readonly instance fields inferred from the effects' success types. */
    export type Fields<S> = Source<S> extends Effect.Effect<infer A, any, any>
        ? Readonly<A>
        : { readonly [K in keyof Source<S>]: Effect.Success<Source<S>[K]> }
    /** Errors that can occur while resolving fields. */
    export type SpecError<S> = Effect.Error<SourceEffects<Source<S>>>
    /** Services required to resolve the fields. */
    export type SpecServices<S> = Effect.Services<SourceEffects<Source<S>>>

    /** Errors that can occur in the instance's init hook. */
    export type InitError<T> = T extends { readonly [init]: infer H } ? Hook.Hook.Error<H> : never
    /** Services required by the instance's init hook. */
    export type InitServices<T> = T extends { readonly [init]: infer H } ? Hook.Hook.Services<H> : never

    export namespace extend {
        export type Result<Self extends abstract new(...args: any) => any, S, Added> =
            & Class<S, InstanceType<Self> & Added>
            & Omit<Self, "prototype" | "make" | "extend">

        /** Constrains a child spec to accept compatible arguments and preserve or narrow inherited field types. */
        export type Compatible<S, S2> = [keyof Fields<S>] extends [never]
            ? S2
            : S2 extends (...args: infer A) => infer R
                ? (...args: ((...args: Args<S>) => void) extends ((...args: A) => void) ? A : Args<S>) => R & Narrowing<S, R>
                : S2 & Narrowing<S, S2>

        /** Combines both specs, giving child fields precedence and sharing arguments by position. */
        export type Merge<S, S2> = IsEmpty<S> extends true
            ? S2
            : [S, S2] extends [AnySource, AnySource]
                ? MergeSource<S, S2>
                : (...args: MergeArgs<Args<S>, Args<S2>>) => MergeSource<Source<S>, Source<S2>>

        type Tail<T extends unknown[]> = T extends [unknown?, ...infer Rest] ? Rest : never

        // An argument is optional only when both specs allow omitting it.
        type MergeHead<A extends unknown[], B extends unknown[]> = [[], []] extends [A, B]
            ? [(A[0] & B[0])?]
            : [A[0] & B[0]]

        type MergeArgs<A extends unknown[], B extends unknown[]> = A extends [] ? B
            : B extends [] ? A
            : "0" extends keyof A | keyof B
                ? [...MergeHead<A, B>, ...MergeArgs<Tail<A>, Tail<B>>]
                : Array<A[number] & B[number]>

        type MergeSource<A, B> = A extends AnyEffectSource
            ? MergeEffects<A, B>
            : B extends AnyEffectSource
                ? MergeEffects<A, B>
                : Omit<A, keyof B> & B

        type MergeEffects<S, S2> = Effect.Effect<
            Omit<Fields<S>, keyof Fields<S2>> & Fields<S2>,
            SpecError<S> | SpecError<S2>,
            SpecServices<S> | SpecServices<S2>
        >

        type IsEmpty<S> = S extends (...args: any[]) => any
            ? false
            : [keyof S] extends [never] ? true : false

        type Narrowing<S, M> = M extends Effect.Effect<infer A, any, any>
            ? Effect.Effect<{ readonly [K in keyof Fields<S> & keyof A]: Fields<S>[K] }, any, any>
            : { readonly [K in keyof Fields<S> & keyof M]: Effect.Effect<Fields<S>[K], any, any> }
    }
}

/** Checks whether a value is a Class. */
export const isClass = (u: unknown): u is Class<unknown, Instance<unknown, unknown, unknown>> => Predicate.hasProperty(u, ClassTypeId)


interface AnyClass extends Pipeable.Pipeable {
    readonly [ClassTypeId]: ClassTypeId
    readonly [spec]: Class.AnySpec
    new(fields: Record<string | number | symbol, any>): Instance<Class.AnyRecordSource, unknown, unknown>
}

class EffectClassImpl {
    static readonly [ClassTypeId] = ClassTypeId
    static readonly [spec]: Class.AnySpec = {}

    static extend(this: AnyClass, fields: Class.AnySpec = {}) {
        const parent = this[spec]
        return class extends this {
            static override [spec] = (...args: any[]) => merge(
                applyArgs(parent, args),
                applyArgs(fields, args),
            )
        }
    }

    static make(this: AnyClass, ...args: any[]) {
        return Effect.gen({ self: this }, function*() {
            const instance = new this(yield* runSpec(this[spec], args))

            const once = yield* Effect.cached(Hook.run(instance[init]))
            Object.defineProperty(instance, init, {
                value: Hook.make(once),
                writable: false,
                enumerable: false,
                configurable: false,
            })
            yield* once

            return instance
        })
    }

    static pipe() {
        return Pipeable.pipeArguments(this, arguments)
    }

    constructor(fields: Record<PropertyKey, unknown>) {
        for (const key of Reflect.ownKeys(fields)) {
            if (!Object.prototype.propertyIsEnumerable.call(fields, key))
                continue

            Object.defineProperty(this, key, {
                value: fields[key],
                writable: false,
                enumerable: true,
                configurable: false,
            })
        }
    }

    get [init]() {
        return Hook.make(Effect.void)
    }

    pipe() {
        return Pipeable.pipeArguments(this, arguments)
    }
}

const applyArgs = (spec: Class.AnySpec, args: any[]) =>
    !Effect.isEffect(spec) && typeof spec === "function" ? spec(...args) : spec

const runSpec = (spec: Class.AnySpec, args: any[]) => {
    const resolved = applyArgs(spec, args)
    return Effect.isEffect(resolved) ? resolved : Effect.all(resolved)
}

const merge = (parent: Class.AnySource, child: Class.AnySource): Class.AnySource =>
    Effect.isEffect(parent) || Effect.isEffect(child)
        ? Effect.zipWith(
            runSpec(parent, []),
            runSpec(child, []),
            (a, b) => ({ ...a, ...b }),
        )
        : { ...parent, ...child }


/** The base class with no fields and a no-op init hook. */
export const Root = EffectClassImpl as Class<{}, Instance<{}, never, never>>

export declare namespace of {
    export type Result<S> = Class.extend.Result<typeof Root, S, Class.Fields<S>>
}

/**
 * Creates a base class with no fields.
 *
 * @example
 * ```ts
 * class Server extends Class.of() {}
 *
 * const server = Effect.runSync(Server.make())
 * ```
 */
export function of(spec?: undefined): of.Result<{}>
/**
 * Creates a base class with the supplied fields.
 *
 * @example
 * ```ts
 * class Server extends Class.of({
 *     port: Effect.succeed(8080),
 * }) {}
 *
 * const server = Effect.runSync(Server.make())
 * console.log(server.port) // 8080
 * ```
 *
 * @example
 * Pass arguments to `make`.
 * ```ts
 * class Timer extends Class.of((name: string) => ({
 *     name: Effect.succeed(name),
 *     startedAt: Clock.currentTimeMillis,
 * })) {}
 *
 * const timer = Effect.runSync(Timer.make("upload"))
 * ```
 *
 * @example
 * Build several fields from one effect.
 * ```ts
 * class Counter extends Class.of(Effect.gen(function*() {
 *     const count = yield* Ref.make(0)
 *     return {
 *         read: Ref.get(count),
 *         increment: Ref.update(count, n => n + 1),
 *     }
 * })) {}
 *
 * const counter = Effect.runSync(Counter.make())
 * Effect.runSync(counter.increment)
 * console.log(Effect.runSync(counter.read)) // 1
 * ```
 *
 * @example
 * Validate an argument before creating the instance.
 * ```ts
 * class Endpoint extends Class.of(Effect.fnUntraced(function*(url: string) {
 *     const parsed = yield* Effect.try(() => new URL(url))
 *     return { host: parsed.host, path: parsed.pathname }
 * })) {}
 *
 * const endpoint = Effect.runSync(Endpoint.make("https://example.com/api"))
 * console.log(endpoint.path) // "/api"
 * ```
 */
export function of<const S extends Class.AnySpec>(spec: S): of.Result<S>
export function of<S extends Class.AnySpec>(spec?: S) {
    return Root.extend(spec ?? {})
}
