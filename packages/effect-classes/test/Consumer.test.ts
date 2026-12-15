import { describe, expect, test } from "bun:test"
import { Context, Deferred, Effect, Layer, type Scope } from "effect"
import { Consumer } from "../src/index.js"


type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2)
    ? true
    : false

class Settings extends Context.Service<Settings, { readonly prefix: string }>()("test/Settings") {}

describe("Consumer.uses", () => {
    test("make resolves captures before field initialization and resolves them anew on each run", async () => {
        let captures = 0

        class Job extends Consumer.uses({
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
        class Job extends Consumer.uses({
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

        class Job extends Consumer.uses({ value: Effect.fail(failure) }) {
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

describe("Consumer.with", () => {
    test("extends an abstract parent, accumulates captures, and keeps parent statics", async () => {
        class Limit extends Context.Service<Limit, number>()("test/Limit") {}

        abstract class Base extends Consumer.uses({ settings: Settings }) {
            static readonly category = "jobs"
            abstract readonly label: string
        }

        class Worker extends Base.with({ limit: Limit }) {
            readonly label = `${this.settings.prefix}:${this.limit}`
        }

        class NamedWorker extends Worker.with({ suffix: Effect.succeed("named") }) {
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
        class Base extends Consumer.uses({ id: Effect.succeed(12) }) {}
        const Extended = Base.with({ extra: Effect.die("capture belongs to the extended branch") })

        class Plain extends Base {
            readonly label = `job-${this.id}`
        }

        const plain = await Effect.runPromise(Plain.make())

        expect(plain).toBeInstanceOf(Plain)
        expect(plain).not.toBeInstanceOf(Extended)
        expect(plain.label).toBe("job-12")
    })

    test("rejects a capture name inherited from an ancestor", () => {
        class Base extends Consumer.uses({ id: Effect.succeed(12) }) {}
        class Child extends Base.with({ name: Effect.succeed("child") }) {}

        expect(() => {
            // @ts-expect-error An inherited capture name cannot be reused.
            Child.with({ id: Effect.succeed(13) })
        }).toThrow(/Already captured.*\bid\b/)
    })
})

describe("Consumer.init", () => {
    test("an override can initialize the parent and then use the child's captures", async () => {
        const events: Array<string> = []

        class Parent extends Consumer.uses({ prefix: Effect.succeed("job") }) {
            [Consumer.init]() {
                return Effect.sync(() => {
                    events.push(this.label)
                })
            }

            readonly label = `${this.prefix}-ready`
        }

        class Child extends Parent.with({ suffix: Effect.succeed("child") }) {
            override [Consumer.init]() {
                return super[Consumer.init]().pipe(
                    Effect.andThen(Effect.sync(() => {
                        events.push(this.suffix)
                    })),
                )
            }
        }

        const child = await Effect.runPromise(Child.make())

        expect(child.label).toBe("job-ready")
        expect(events).toEqual(["job-ready", "child"])
    })

    test("a field hook runs once per instance and subsequent calls replay its result", async () => {
        let runs = 0

        class Job extends Consumer.uses({}) {
            readonly [Consumer.init] = () => Effect.sync(() => ({ run: ++runs }))
        }

        const make = Job.make()
        const first = await Effect.runPromise(make)
        const second = await Effect.runPromise(make)
        expect(runs).toBe(2)

        const firstResult = await Effect.runPromise(first[Consumer.init]())
        const replay = await Effect.runPromise(first[Consumer.init]())
        const secondResult = await Effect.runPromise(second[Consumer.init]())

        expect(firstResult).toEqual({ run: 1 })
        expect(replay).toBe(firstResult)
        expect(secondResult).toEqual({ run: 2 })
        expect(runs).toBe(2)
        expect(Reflect.set(first, Consumer.init, () => Effect.void)).toBe(false)
    })

    test("a hook failure propagates through make with the hook's service requirement", async () => {
        class SetupError extends Error {
            readonly _tag = "SetupError"
        }
        const failure = new SetupError("init failed")

        class Job extends Consumer.uses({}) {
            [Consumer.init]() {
                return Settings.pipe(Effect.andThen(Effect.fail(failure)))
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

        class Worker extends Consumer.uses({
            settings: Settings,
            started: Deferred.make<void>(),
        }) {
            [Consumer.init]() {
                return Effect.gen({ self: this }, function*() {
                    yield* Effect.forkScoped(
                        Deferred.succeed(this.started, undefined).pipe(
                            Effect.andThen(Effect.never),
                            Effect.onInterrupt(() => Effect.sync(() => {
                                events.push("worker stopped")
                            })),
                        ),
                    )
                    yield* Deferred.await(this.started)
                })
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
