// biome-ignore-all lint/complexity/noArguments: Pipeable.pipeArguments takes IArguments
// biome-ignore-all lint/complexity/noThisInStatic: static `this` must be the subclass, not Root
// biome-ignore-all lint/complexity/noBannedTypes: `{}` is the empty spec: no captures
import { Effect, Pipeable, Predicate } from "effect"
import * as Hook from "./Hook.js"


export const ClassTypeId: unique symbol = Symbol.for("@effect-class/Class/Class")
export type ClassTypeId = typeof ClassTypeId

export const spec: unique symbol = Symbol.for("@effect-class/Class/spec")
export type spec = typeof spec

export const init: unique symbol = Symbol.for("@effect-class/Class/init")
export type init = typeof init


export interface Class<S, I>
extends Pipeable.Pipeable {
    readonly [ClassTypeId]: ClassTypeId
    readonly [spec]: S
    new(fields: Class.Fields<S>): I

    make<T>(
        this: new(fields: Class.Fields<S>) => T,
        ...args: Class.Args<S>
    ): Effect.Effect<T, Class.SpecError<S> | Class.InitError<T>, Class.SpecServices<S> | Class.InitServices<T>>

    extend<Self extends abstract new(fields: Class.Fields<S>) => any, const S2 extends Class.AnySpec>(
        this: Self,
        spec: Class.extend.Compatible<S, S2>,
    ): Class.extend.Result<Self, Class.extend.Merge<S, S2>, Class.Fields<S2>>
}

export type Instance<S, E, R> =
    & Pipeable.Pipeable
    & Class.Fields<S>
    & { get [init](): Hook.Hook<E, R> }

export declare namespace Class {
    export type AnyRecordSource = Record<string | number | symbol, Effect.Effect<any, any, any>>
    export type AnyEffectSource = Effect.Effect<Record<string | number | symbol, any>, any, any>
    export type AnySource = AnyRecordSource | AnyEffectSource
    export type AnySpec = AnySource | ((...args: any[]) => AnySource)

    export type Source<S> = S extends (...args: any[]) => infer R ? R : S
    export type Args<S> = S extends (...args: infer A) => any ? A : []
    export type Fields<S> = Source<S> extends Effect.Effect<infer A, any, any>
        ? Readonly<A>
        : { readonly [K in keyof Source<S>]: Effect.Success<Source<S>[K]> }
    export type SpecError<S> = Source<S> extends Effect.Effect<any, infer E, any>
        ? E
        : Effect.Error<Source<S>[keyof Source<S>]>
    export type SpecServices<S> = Source<S> extends Effect.Effect<any, any, infer R>
        ? R
        : Effect.Services<Source<S>[keyof Source<S>]>

    export type InitError<T> = T extends { readonly [init]: infer H } ? Hook.Hook.Error<H> : never
    export type InitServices<T> = T extends { readonly [init]: infer H } ? Hook.Hook.Services<H> : never

    export namespace extend {
        export type Result<Self extends abstract new(...args: any) => any, S, Added> =
            & Class<S, InstanceType<Self> & Added>
            & Omit<Self, "prototype" | "make" | "extend">

        export type Compatible<S, S2> = [keyof Fields<S>] extends [never]
            ? S2
            : S2 extends (...args: infer A) => infer R
                ? (...args: [MergeArgs<Args<S>, A>] extends [never] ? Args<S> : A) => R & Narrowing<S, R>
                : S2 & Narrowing<S, S2>

        export type Merge<S, S2> = IsEmpty<S> extends true
            ? S2
            : [S, S2] extends [AnySource, AnySource]
                ? MergeSource<S, S2>
                : (...args: MergeArgs<Args<S>, Args<S2>>) => MergeSource<S, S2>

        type MergeArgs<A extends any[], B extends any[]> = true extends Accepts<A, B> | Accepts<B, A>
            ? Required<A> extends [...Required<B>, any, ...any[]] ? MergeEach<A, B> : MergeEach<B, A>
            : never

        type MergeEach<Long extends any[], Short extends any[]> = {
            [I in keyof Long]: I extends keyof Short ? MergeArg<Long[I], Short[I]> : Long[I]
        }

        type MergeArg<A, B> = [A, keyof B] extends [B, keyof A]
            ? A
            : [B, keyof A] extends [A, keyof B] ? B : A & B

        type Accepts<P extends any[], A extends any[]> = ((...args: P) => void) extends ((...args: A) => void) ? true : false

        type MergeSource<S, S2> = [Source<S>, Source<S2>] extends [AnyRecordSource, AnyRecordSource]
            ? Omit<Source<S>, keyof Source<S2>> & Source<S2>
            : Effect.Effect<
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

export const isClass = (u: unknown): u is Class<unknown, Instance<unknown, unknown, unknown>> => Predicate.hasProperty(u, ClassTypeId)


interface AnyClass extends Pipeable.Pipeable {
    readonly [ClassTypeId]: ClassTypeId
    readonly [spec]: Class.AnySpec
    new(fields: Record<string | number | symbol, any>): Instance<Class.AnyRecordSource, unknown, unknown>
}

class EffectClassImpl {
    static readonly [ClassTypeId] = ClassTypeId
    static readonly [spec]: Class.AnySpec = {}

    static extend(this: AnyClass, fields: Class.AnySpec) {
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

    constructor(fields: Record<string, unknown>) {
        for (const [key, value] of Object.entries(fields))
            Object.defineProperty(this, key, {
                value,
                writable: false,
                enumerable: true,
                configurable: false,
            })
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


export const Root = EffectClassImpl as Class<{}, Instance<{}, never, never>>

export const of = <const S extends Class.AnySpec>(spec: S) => Root.extend(spec)
