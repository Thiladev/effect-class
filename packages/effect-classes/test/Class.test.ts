import { describe, expect, test } from "bun:test"
import { Context, Deferred, Effect, Layer, type Scope } from "effect"
import { Class, Hook } from "../src/index.js"


type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2)
    ? true
    : false

class Settings extends Context.Service<Settings, { readonly prefix: string }>()("test/Settings") {}

describe("Class.of", () => {
    test("make resolves captures before field initialization and resolves them anew on each run", async () => {
        let captures = 0

        class Job extends Class.of({
            settings: Settings,
            sequence: Effect.sync(() => ({ value: ++captures })),
        }) {
            readonly label = `${this.settings.prefix}-${this.sequence.value}`
        }

        const make = Job.make()
        expect<Equal<typeof make, Effect.Effect<Job, never, Settings>>>(true).toBe(true)

        const provided = make.pipe(Effect.provideService(Settings, { prefix: "job" }))
        expect(captures).toBe(0)

        const first = await Effect.runPromise(provided)
        const second = await Effect.runPromise(provided)

        expect(first).toBeInstanceOf(Job)
        expect(first.label).toBe("job-1")
        expect(second.label).toBe("job-2")
    })

    test("the constructor accepts resolved values and installs readonly fields", () => {
        class Job extends Class.of({
            settings: Settings,
            suffix: Effect.succeed("default"),
        }) {
            readonly label = `${this.settings.prefix}-${this.suffix}`
        }

        const settings = { prefix: "manual" }
        const instance = new Job({ settings, suffix: "override" })

        expect<Equal<Pick<Job, "suffix">, { readonly suffix: string }>>(true).toBe(true)
        expect(instance.label).toBe("manual-override")
        expect(instance.settings).toBe(settings)
        expect(Reflect.set(instance, "suffix", "replacement")).toBe(false)
        expect(Reflect.deleteProperty(instance, "suffix")).toBe(false)
        expect(instance.suffix).toBe("override")
    })

    test("a failed capture returns the original error before construction", async () => {
        const failure = new Error("capture failed")
        let constructed = false

        class Job extends Class.of({ value: Effect.fail(failure) }) {
            constructor(fields: { readonly value: never }) {
                super(fields)
                constructed = true
            }
        }

        const error = await Effect.runPromise(Effect.flip(Job.make()))

        expect(error).toBe(failure)
        expect(constructed).toBe(false)
    })
})

describe("Class.extend", () => {
    test("extends an abstract parent, accumulates captures, and keeps parent statics", async () => {
        class Limit extends Context.Service<Limit, number>()("test/Limit") {}

        abstract class Base extends Class.of({ settings: Settings }) {
            static readonly category = "jobs"
            abstract readonly label: string
        }

        class Worker extends Base.extend({ limit: Limit }) {
            readonly label = `${this.settings.prefix}:${this.limit}`
        }

        class NamedWorker extends Worker.extend({ suffix: Effect.succeed("named") }) {
            readonly name = `${this.label}:${this.suffix}`
        }

        const make = NamedWorker.make()
        expect<Equal<typeof make, Effect.Effect<NamedWorker, never, Settings | Limit>>>(true).toBe(true)

        const worker = await Effect.runPromise(
            make.pipe(
                Effect.provideService(Settings, { prefix: "batch" }),
                Effect.provideService(Limit, 4),
            ),
        )

        expect(worker).toBeInstanceOf(NamedWorker)
        expect(worker).toBeInstanceOf(Base)
        expect(worker.name).toBe("batch:4:named")
        expect(NamedWorker.category).toBe("jobs")
    })

    test("a plain subclass can still make instances after a branch adds captures", async () => {
        class Base extends Class.of({ id: Effect.succeed(12) }) {}
        const Extended = Base.extend({ extra: Effect.die("capture belongs to the extended branch") })

        class Plain extends Base {
            readonly label = `job-${this.id}`
        }

        const plain = await Effect.runPromise(Plain.make())

        expect(plain).toBeInstanceOf(Plain)
        expect(plain).not.toBeInstanceOf(Extended)
        expect(plain.label).toBe("job-12")
    })

    test("an inherited capture can be overridden with an assignable type, and the override wins", async () => {
        class Base extends Class.of({ id: Effect.succeed<number>(12) }) {}
        class Child extends Base.extend({ name: Effect.succeed("child") }) {}
        class Override extends Child.extend({ id: Effect.succeed(13 as const) }) {}

        const make = Override.make()
        expect<Equal<typeof make, Effect.Effect<Override, never, never>>>(true).toBe(true)

        const instance = await Effect.runPromise(make)
        expect<Equal<typeof instance.id, 13>>(true).toBe(true)
        expect(instance.id).toBe(13)
        expect(instance.name).toBe("child")
    })

    test("an inherited capture cannot be overridden with an incompatible type", () => {
        class Base extends Class.of({ id: Effect.succeed<number>(12) }) {}

        // @ts-expect-error A string is not assignable to the inherited number field.
        void Base.extend({ id: Effect.succeed("thirteen") })
    })
})

describe("Class.init", () => {
    test("an override can initialize the parent and then use the child's captures", async () => {
        const events: Array<string> = []

        class Parent extends Class.of({ prefix: Effect.succeed("job") }) {
            override get [Class.init]() {
                return Hook.make(Effect.sync(() => {
                    events.push(this.label)
                }))
            }

            readonly label = `${this.prefix}-ready`
        }

        class Child extends Parent.extend({ suffix: Effect.succeed("child") }) {
            override get [Class.init]() {
                return Hook.make(Hook.run(super[Class.init]).pipe(
                    Effect.andThen(Effect.sync(() => {
                        events.push(this.suffix)
                    })),
                ))
            }
        }

        const child = await Effect.runPromise(Child.make())

        expect(child.label).toBe("job-ready")
        expect(events).toEqual(["job-ready", "child"])
    })

    test("init runs once per instance and reading it afterwards replays without running again", async () => {
        let runs = 0

        class Job extends Class.of({}) {
            override get [Class.init]() {
                return Hook.make(Effect.sync(() => { runs++ }))
            }
        }

        const make = Job.make()
        const first = await Effect.runPromise(make)
        const second = await Effect.runPromise(make)
        expect(runs).toBe(2)

        await Effect.runPromise(Hook.run(first[Class.init]))
        await Effect.runPromise(Hook.run(first[Class.init]))
        await Effect.runPromise(Hook.run(second[Class.init]))
        expect(runs).toBe(2)

        expect(Reflect.set(first, Class.init, Effect.void)).toBe(false)
    })

    test("a class without init gets the default, which does nothing", async () => {
        class Job extends Class.of({ id: Effect.succeed(1) }) {}

        const make = Job.make()
        expect<Equal<typeof make, Effect.Effect<Job, never, never>>>(true).toBe(true)
        expect((await Effect.runPromise(make)).id).toBe(1)
    })

    test("a hook failure propagates through make with the hook's service requirement", async () => {
        class SetupError extends Error {
            readonly _tag = "SetupError"
        }
        const failure = new SetupError("init failed")

        class Job extends Class.of({}) {
            override get [Class.init]() {
                return Hook.make(Settings.pipe(Effect.andThen(Effect.fail(failure))))
            }
        }

        const make = Job.make()
        expect<Equal<typeof make, Effect.Effect<Job, SetupError, Settings>>>(true).toBe(true)

        const error = await Effect.runPromise(
            Effect.flip(make).pipe(Effect.provideService(Settings, { prefix: "job" })),
        )

        expect(error).toBe(failure)
    })

    test("Layer.effect keeps the init worker alive during use and stops it when the layer closes", async () => {
        const events: Array<string> = []

        class Worker extends Class.of({
            settings: Settings,
            started: Deferred.make<void>(),
        }) {
            override get [Class.init]() {
                return Hook.make(Effect.gen({ self: this }, function*() {
                    yield* Effect.forkScoped(
                        Deferred.succeed(this.started, undefined).pipe(
                            Effect.andThen(Effect.never),
                            Effect.onInterrupt(() => Effect.sync(() => {
                                events.push("worker stopped")
                            })),
                        ),
                    )
                    yield* Deferred.await(this.started)
                }))
            }

            readonly use = () => this.settings.prefix
        }

        class WorkerService extends Context.Service<WorkerService, Pick<Worker, "use">>()("test/Worker") {}

        const make = Worker.make()
        expect<Equal<typeof make, Effect.Effect<Worker, never, Settings | Scope.Scope>>>(true).toBe(true)

        const layer = Layer.effect(WorkerService, make)
        expect<Equal<typeof layer, Layer.Layer<WorkerService, never, Settings>>>(true).toBe(true)

        await Effect.runPromise(Effect.gen(function*() {
            yield* Effect.gen(function*() {
                const { use } = yield* WorkerService
                expect(events).toEqual([])
                events.push(use())
            }).pipe(
                Effect.provide(layer),
                Effect.provideService(Settings, { prefix: "worker used" }),
            )

            expect(events).toEqual(["worker used", "worker stopped"])
        }))
    })
})
