import { describe, expect, test } from "bun:test"
import { Context, Effect } from "effect"
import { Class, Hook } from "../src/index.js"


type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2)
    ? true
    : false

class Db extends Context.Service<Db, { readonly ping: Effect.Effect<void> }>()("test/Db") {}
class SetupError { readonly _tag = "SetupError" }

describe("Hook", () => {
    const events: Array<string> = []

    class Parent extends Class.of({ name: Effect.succeed("parent") }) {
        override get [Class.init]() {
            return Hook.make(Effect.sync(() => { events.push(this.name) }))
        }
    }

    // Widens the requirements
    class Child extends Parent {
        override get [Class.init]() {
            return Hook.make(Hook.run(super[Class.init]).pipe(
                Effect.andThen(Db.use((db) => db.ping)),
                Effect.andThen(Effect.sync(() => { events.push("child") })),
            ))
        }
    }

    // Widens the errors, through `.extend`
    class GrandChild extends Child.extend({ extra: Effect.succeed("grandchild") }) {
        override get [Class.init]() {
            return Hook.make(Hook.run(super[Class.init]).pipe(
                Effect.andThen(Effect.sync(() => { events.push(this.extra) })),
                Effect.andThen(Effect.fail(new SetupError())),
            ))
        }
    }

    class Inherits extends GrandChild {}

    test("an overriding init can widen the error and requirement types", () => {
        const parent = Parent.make()
        const child = Child.make()
        const grandChild = GrandChild.make()
        const inherits = Inherits.make()

        expect<Equal<typeof parent, Effect.Effect<Parent, never, never>>>(true).toBe(true)
        expect<Equal<typeof child, Effect.Effect<Child, never, Db>>>(true).toBe(true)
        expect<Equal<typeof grandChild, Effect.Effect<GrandChild, SetupError, Db>>>(true).toBe(true)
        expect<Equal<typeof inherits, Effect.Effect<Inherits, SetupError, Db>>>(true).toBe(true)
    })

    test("make preserves init requirements when specializing a generic class", () => {
        class Job<T> extends GrandChild {
            readonly results: T[] = []
        }

        const job = (Job<number>).make()
        expect<Equal<typeof job, Effect.Effect<Job<number>, SetupError, Db>>>(true).toBe(true)
        // @ts-expect-error An explicit instance type cannot erase the hook.
        void Job.make<object>()
    })

    test("overrides run through super, parent first", async () => {
        events.length = 0
        const error = await Effect.runPromise(
            GrandChild.make().pipe(
                Effect.flip,
                Effect.provideService(Db, { ping: Effect.sync(() => { events.push("ping") }) }),
            ),
        )

        expect(error).toBeInstanceOf(SetupError)
        expect(events).toEqual(["parent", "ping", "child", "grandchild"])
    })

    test("an override may narrow the types", () => {
        class Quiet extends GrandChild {
            override get [Class.init]() {
                return Hook.make(Effect.void)
            }
        }
        const quiet = Quiet.make()
        expect<Equal<typeof quiet, Effect.Effect<Quiet, never, never>>>(true).toBe(true)
    })

    test("an init must return a Hook", () => {
        class Plain extends Class.of({}) {
            // @ts-expect-error A plain Effect is not a Hook.
            override get [Class.init]() {
                return Effect.fail(new SetupError())
            }
        }
        void Plain
    })
})
