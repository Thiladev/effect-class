import { Effect } from "effect"


export const HookTypeId: unique symbol = Symbol.for("@effect-classes/Hook/Hook")
export type HookTypeId = typeof HookTypeId

export interface Hook<E, R> {
    readonly [HookTypeId]: { _(error: E, services: R): void }
    readonly effect: Effect.Effect<void, unknown, unknown>
}

export declare namespace Hook {
    export type Error<H> = H extends Hook<infer E, any> ? E : never
    export type Services<H> = H extends Hook<any, infer R> ? R : never
}

/** Boxes an init effect into a `Hook`. Its success value is discarded. */
export const make = <A, E, R>(effect: Effect.Effect<A, E, R>): Hook<E, R> => ({
    [HookTypeId]: { _: () => {} },
    effect: Effect.asVoid(effect),
})

/** Unboxes a `Hook` into its effect, with its real error and requirement types. */
export const run = <E, R>(self: Hook<E, R>): Effect.Effect<void, E, R> => self.effect as Effect.Effect<void, E, R>
