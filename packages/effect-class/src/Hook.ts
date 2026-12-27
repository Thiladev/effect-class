import { Effect } from "effect"


export const HookTypeId: unique symbol = Symbol.for("@effect-class/Hook/Hook")
export type HookTypeId = typeof HookTypeId

/** An initialization effect with error type `E` and required services `R`. */
export interface Hook<E, R> {
    readonly [HookTypeId]: { _(error: E, services: R): void }
    /** The underlying effect. Use `Hook.run` to recover its error and service types. */
    readonly effect: Effect.Effect<void, unknown, unknown>
}

export declare namespace Hook {
    /** Errors the hook can fail with. */
    export type Error<H> = H extends Hook<infer E, any> ? E : never
    /** Services required to run the hook. */
    export type Services<H> = H extends Hook<any, infer R> ? R : never
}

/** Creates an init hook */
export const make = <A, E, R>(effect: Effect.Effect<A, E, R>): Hook<E, R> => ({
    [HookTypeId]: { _: () => {} },
    effect: Effect.asVoid(effect),
})

/** Runs the hook */
export const run = <E, R>(self: Hook<E, R>): Effect.Effect<void, E, R> => self.effect as Effect.Effect<void, E, R>
