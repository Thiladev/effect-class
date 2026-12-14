import { Effect } from "effect"


export const SpecTypeId: unique symbol = Symbol.for("@effect-classes/Consumer/Spec")
export type SpecTypeId = typeof SpecTypeId

export const init: unique symbol = Symbol.for("@effect-classes/Consumer/init")
export type init = typeof init


export interface Class<S, E, R, I = Class.Fields<S>> {
    readonly [SpecTypeId]: S
    new(fields: Class.Fields<S>): I

    make<T>(
        this: new(fields: Class.Fields<S>) => T,
    ): Effect.Effect<T, E | Class.InitError<T>, R | Class.InitServices<T>>

    with<Self extends abstract new(fields: Class.Fields<S>) => any, const S2 extends Class.Spec>(
        this: Self,
        spec: Class.with_.NoOverlap<S, S2>,
    ): Class.with_.Result<Self, S & S2, E | Effect.Error<S2[keyof S2]>, R | Effect.Services<S2[keyof S2]>, Class.Fields<S2>>
}

export declare namespace Class {
    export type Spec = Record<string | number | symbol, Effect.Effect<any, any, any>>
    export type Fields<S> = { readonly [K in keyof S]: Effect.Success<S[K]> }
    export type InitError<T> = T extends { [init](): Effect.Effect<infer _A, infer E, infer _R> } ? E : never
    export type InitServices<T> = T extends { [init](): Effect.Effect<infer _A, infer _E, infer R> } ? R : never

    export namespace with_ {
        export type Result<Self extends abstract new(...args: any) => any, S, E, R, Added> =
            & Class<S, E, R, InstanceType<Self> & Added>
            & Omit<Self, "prototype" | "make" | "with">

        export type NoOverlap<S, S2> = S2 & { readonly [K in keyof S & keyof S2]: never }
    }
}


interface AnyClass {
    [SpecTypeId]: Class.Spec
    new(fields: Class.Fields<Class.Spec>): {
        [init]?: () => Effect.Effect<unknown, unknown, unknown>
    }
}

const make = Effect.fnUntraced(function*(this: AnyClass) {
    const fields = yield* Effect.all(this[SpecTypeId])
    const instance = new this(fields)

    const hook = instance[init]
    if (typeof hook === "function") {
        const once = yield* Effect.cached(hook.call(instance))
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

function with_(this: AnyClass, extra: Class.Spec) {
    const overlap = Object.keys(extra).filter((k) => k in this[SpecTypeId])
    if (overlap.length > 0)
        throw new Error(`Already captured by ${this.name || "the parent class"}: ${overlap.join(", ")}`)

    const merged = { ...this[SpecTypeId], ...extra }
    return class extends this {
        static override [SpecTypeId] = merged
    }
}

class Root {
    static [SpecTypeId]: Class.Spec = {}
    static make = make
    static with = with_

    constructor(fields: Record<string, unknown>) {
        for (const [key, value] of Object.entries(fields))
            Object.defineProperty(this, key, {
                value,
                writable: false,
                enumerable: true,
                configurable: false,
            })
    }
}


export const uses = <const S extends Class.Spec>(
    spec: S,
): Class<S, Effect.Error<S[keyof S]>, Effect.Services<S[keyof S]>> => Root.with(spec) as any
