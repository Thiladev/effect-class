// biome-ignore-all lint/complexity/noArguments: Pipeable.pipeArguments takes IArguments
// biome-ignore-all lint/complexity/noThisInStatic: static `this` must be the subclass, not Root
import { Effect, Pipeable } from "effect"


// export const SpecTypeId: unique symbol = Symbol.for("@effect-classes/Consumer/Spec")
// export type SpecTypeId = typeof SpecTypeId

export const spec: unique symbol = Symbol.for("@effect-classes/Consumer/spec")
export type spec = typeof spec

export const init: unique symbol = Symbol.for("@effect-classes/Consumer/init")
export type init = typeof init


export interface Class<S, I = Instance<S, any, any>>
extends Pipeable.Pipeable {
    readonly [spec]: S
    new(fields: Class.Fields<S>): I

    make<T>(
        this: new(fields: Class.Fields<S>) => T,
        ...args: Class.Args<S>
    ): Effect.Effect<T, Class.SpecError<S> | Class.InitError<T>, Class.SpecServices<S> | Class.InitServices<T>>

    with<Self extends abstract new(fields: Class.Fields<S>) => any, const S2 extends Class.Spec>(
        this: Self,
        spec: Class.with_.Compatible<S, S2>,
    ): Class.with_.Result<Self, Class.with_.Merge<S, S2>, Class.Fields<S2>>
}

export type Instance<S, E, R> =
    & Pipeable.Pipeable
    & Class.Fields<S>
    & { [init]?(...args: Class.Args<S>): Effect.Effect<void, E, R> }

export declare namespace Class {
    export type Members = Record<string | number | symbol, Effect.Effect<any, any, any>>
    export type Spec = Members | ((...args: any[]) => Members)

    export type Resolved<S> = S extends (...args: any[]) => infer R ? R : S
    export type Args<S> = S extends (...args: infer A) => any ? A : []
    export type Fields<S> = { readonly [K in keyof Resolved<S>]: Effect.Success<Resolved<S>[K]> }
    export type SpecError<S> = Effect.Error<Resolved<S>[keyof Resolved<S>]>
    export type SpecServices<S> = Effect.Services<Resolved<S>[keyof Resolved<S>]>

    export type InitError<T> = T extends { [init](...args: any): Effect.Effect<infer _A, infer E, infer _R> } ? E : never
    export type InitServices<T> = T extends { [init](...args: any): Effect.Effect<infer _A, infer _E, infer R> } ? R : never

    export namespace with_ {
        export type Result<Self extends abstract new(...args: any) => any, S, Added> =
            & Class<S, InstanceType<Self> & Added>
            & Omit<Self, "prototype" | "make" | "with">

        /** A key the parent already captures may be captured again, if its value is assignable to the parent's. */
        export type Compatible<S, S2> = S2 extends (...args: infer A) => infer R
            ? (...args: A) => R & Narrowing<S, R>
            : S2 & Narrowing<S, S2>

        type Narrowing<S, M> = { readonly [K in keyof Fields<S> & keyof M]: Effect.Effect<Fields<S>[K], any, any> }

        /** The child's captures replace the parent's under the same key. */
        export type Merge<S, S2> = [S, S2] extends [Members, Members]
            ? Omit<S, keyof S2> & S2
            : (...args: Args<S> extends [] ? Args<S2> : Args<S>) => Omit<Resolved<S>, keyof Resolved<S2>> & Resolved<S2>
    }
}


interface AnyClass {
    [spec]: Class.Spec
    new(fields: Class.Fields<Class.Spec>): {
        [init]?(...args: any): Effect.Effect<unknown, unknown, unknown>
    }
}

class Root {
    static [spec]: Class.Spec = {}

    static with(this: AnyClass, fields: Class.Spec) {
        const parent = this[spec]
        return class extends this {
            static override [spec] = (...args: any[]) => ({
                ...resolve(parent, args),
                ...resolve(fields, args),
            })
        }
    }

    static make(this: AnyClass, ...args: any[]) {
        return Effect.gen({ self: this }, function*() {
            const fields = yield* Effect.all(
                typeof this[spec] === "function"
                    ? this[spec](...args)
                    : this[spec]
            )
            const instance = new this(fields)

            const hook = instance[init]
            if (typeof hook === "function") {
                const once = yield* Effect.cached(hook.call(instance, ...args))
                Object.defineProperty(instance, init, {
                    value: () => once,
                    writable: false,
                    enumerable: false,
                    configurable: false
                })
                yield* once
            }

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

    pipe() {
        return Pipeable.pipeArguments(this, arguments)
    }
}

const resolve = (spec: Class.Spec, args: any[]) => typeof spec === "function" ? spec(...args) : spec


export const uses = <const S extends Class.Spec>(
    spec: S,
): Class<S> => (Root as any).with(spec)
