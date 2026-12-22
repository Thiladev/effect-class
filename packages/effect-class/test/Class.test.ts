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

describe("Class.of with a function returning a record", () => {
    test("make passes every argument to the function, on each run", async () => {
        const calls: Array<[string, number]> = []

        class Job extends Class.of((name: string, size: number) => {
            calls.push([name, size])
            return {
                settings: Settings,
                name: Effect.succeed(name),
                size: Effect.succeed(size),
            }
        }) {
            readonly label = `${this.settings.prefix}-${this.name}-${this.size}`
        }

        const make = Job.make("resize", 3)
        expect<Equal<typeof make, Effect.Effect<Job, never, Settings>>>(true).toBe(true)
        expect<Equal<Parameters<typeof Job.make>, [name: string, size: number]>>(true).toBe(true)
        expect(calls).toEqual([])

        const provided = make.pipe(Effect.provideService(Settings, { prefix: "job" }))
        expect((await Effect.runPromise(provided)).label).toBe("job-resize-3")
        await Effect.runPromise(provided)
        expect(calls).toEqual([["resize", 3], ["resize", 3]])
    })
})

describe("Class.of with an effect", () => {
    test("make installs the returned object's properties as readonly fields and runs the effect anew each time", async () => {
        let runs = 0

        class Job extends Class.of(Effect.gen(function*() {
            const settings = yield* Settings
            return { settings, run: ++runs, task: Effect.succeed("left as is") }
        })) {
            readonly label = `${this.settings.prefix}-${this.run}`
        }

        const make = Job.make()
        expect<Equal<typeof make, Effect.Effect<Job, never, Settings>>>(true).toBe(true)
        expect<Equal<Pick<Job, "run">, { readonly run: number }>>(true).toBe(true)

        const provided = make.pipe(Effect.provideService(Settings, { prefix: "job" }))
        expect(runs).toBe(0)

        const first = await Effect.runPromise(provided)
        const second = await Effect.runPromise(provided)

        expect(first).toBeInstanceOf(Job)
        expect(first.label).toBe("job-1")
        expect(second.label).toBe("job-2")
        expect(Effect.isEffect(first.task)).toBe(true)
        expect(Reflect.set(first, "run", 0)).toBe(false)
    })

    test("a service key is run as an effect even though it is also a function", async () => {
        class Job extends Class.of(Settings) {}

        const make = Job.make()
        expect<Equal<typeof make, Effect.Effect<Job, never, Settings>>>(true).toBe(true)

        const job = await Effect.runPromise(make.pipe(Effect.provideService(Settings, { prefix: "job" })))
        expect(job.prefix).toBe("job")
    })

    test("an effect that does not return an object is rejected", () => {
        // @ts-expect-error A number has no properties to install.
        void Class.of(Effect.succeed(1))
    })
})

describe("Class.of with a function returning an effect", () => {
    test("make passes every argument to the function and keeps the effect's error and services", async () => {
        class SizeError extends Error {
            readonly _tag = "SizeError"
        }

        class Job extends Class.of((name: string, size: number) =>
            size > 0
                ? Effect.map(Settings, (settings) => ({ id: `${settings.prefix}-${name}`, size }))
                : Effect.fail(new SizeError())
        ) {}

        const make = Job.make("resize", 3)
        expect<Equal<typeof make, Effect.Effect<Job, SizeError, Settings>>>(true).toBe(true)
        expect<Equal<Parameters<typeof Job.make>, [name: string, size: number]>>(true).toBe(true)

        const provide = Effect.provideService(Settings, { prefix: "job" })
        const job = await Effect.runPromise(make.pipe(provide))
        expect(job.id).toBe("job-resize")
        expect(job.size).toBe(3)

        const error = await Effect.runPromise(Effect.flip(Job.make("resize", 0)).pipe(provide))
        expect(error).toBeInstanceOf(SizeError)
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

describe("Class.extend with effects and functions", () => {
    const track = <A>(events: Array<string>, name: string, value: A) => Effect.sync(() => {
        events.push(name)
        return value
    })

    test("an overridden effect is skipped when parent and child are both records", async () => {
        const events: Array<string> = []

        class Parent extends Class.of({
            id: track(events, "parent id", 1),
            name: track(events, "parent name", "parent"),
        }) {}
        class Child extends Parent.extend({ name: track(events, "child name", "child") }) {}

        const child = await Effect.runPromise(Child.make())
        expect([child.id, child.name]).toEqual([1, "child"])
        expect(events.toSorted()).toEqual(["child name", "parent id"])
    })

    test("an effect parent runs before a record child, and the child's fields win", async () => {
        const events: Array<string> = []

        class Parent extends Class.of(track(events, "parent", { id: 1, name: "parent" })) {}
        class Child extends Parent.extend({ name: track(events, "child", "child"), settings: Settings }) {}

        const make = Child.make()
        expect<Equal<typeof make, Effect.Effect<Child, never, Settings>>>(true).toBe(true)

        const child = await Effect.runPromise(make.pipe(Effect.provideService(Settings, { prefix: "job" })))
        expect(child).toBeInstanceOf(Parent)
        expect([child.id, child.name, child.settings.prefix]).toEqual([1, "child", "job"])
        expect(events).toEqual(["parent", "child"])
    })

    test("a record parent runs in full before an effect child, including the overridden effect", async () => {
        const events: Array<string> = []

        class Parent extends Class.of({
            id: track(events, "parent id", 1),
            name: track(events, "parent name", "parent"),
        }) {}
        class Child extends Parent.extend(track(events, "child", { name: "child" })) {}

        const child = await Effect.runPromise(Child.make())
        expect([child.id, child.name]).toEqual([1, "child"])
        expect(events).toEqual(["parent id", "parent name", "child"])
    })

    test("errors and services from both sides are kept when either one is an effect", async () => {
        class ParentError extends Error {
            readonly _tag = "ParentError"
        }
        class ChildError extends Error {
            readonly _tag = "ChildError"
        }
        const failure = new ParentError()
        const parentId: Effect.Effect<number, ParentError> = Effect.fail(failure)
        const childFields: Effect.Effect<{ readonly id: number }, ChildError, Settings> = Effect.as(Settings, { id: 2 })

        class Parent extends Class.of({ id: parentId }) {}
        class Child extends Parent.extend(childFields) {}

        const make = Child.make()
        expect<Equal<typeof make, Effect.Effect<Child, ParentError | ChildError, Settings>>>(true).toBe(true)

        const error = await Effect.runPromise(
            Effect.flip(make).pipe(Effect.provideService(Settings, { prefix: "job" })),
        )
        expect(error).toBe(failure)
    })

    test("a child function adds arguments to a parent without any", async () => {
        class Parent extends Class.of(Effect.succeed({ id: 1 })) {}
        class Child extends Parent.extend((name: string) => ({ name: Effect.succeed(name) })) {}

        expect<Equal<Parameters<typeof Child.make>, [name: string]>>(true).toBe(true)
        const child = await Effect.runPromise(Child.make("child"))
        expect([child.id, child.name]).toEqual([1, "child"])
    })

    test("parent and child functions both receive the arguments declared by the parent", async () => {
        class Parent extends Class.of((name: string, size: number) => ({
            name: Effect.succeed(name),
            size: Effect.succeed(size),
        })) {}
        class Child extends Parent.extend((name: string) => Effect.succeed({ label: `child-${name}` })) {}

        expect<Equal<Parameters<typeof Child.make>, [name: string, size: number]>>(true).toBe(true)
        const child = await Effect.runPromise(Child.make("resize", 3))
        expect([child.name, child.size, child.label]).toEqual(["resize", 3, "child-resize"])
    })

    test("an effect cannot override, or be overridden, with an incompatible type", () => {
        class FromEffect extends Class.of(Effect.succeed({ id: 12 })) {}
        class FromRecord extends Class.of({ id: Effect.succeed<number>(12) }) {}

        // @ts-expect-error A string is not assignable to the inherited number field.
        void FromEffect.extend({ id: Effect.succeed("thirteen") })
        // @ts-expect-error A string is not assignable to the inherited number field.
        void FromEffect.extend(Effect.succeed({ id: "thirteen" }))
        // @ts-expect-error A string is not assignable to the inherited number field.
        void FromRecord.extend(Effect.succeed({ id: "thirteen" }))
        // @ts-expect-error A string is not assignable to the inherited number field.
        void FromRecord.extend(() => Effect.succeed({ id: "thirteen" }))
    })
})

describe("Class.extend combinations", () => {
    const parentRecord = { id: Effect.succeed(1), name: Effect.succeed("parent") }
    const parentEffect = Effect.succeed({ id: 1, name: "parent" })
    const parentRecordFn = (arg: string) => ({ ...parentRecord, parentArg: Effect.succeed(arg) })
    const parentEffectFn = (arg: string) => Effect.succeed({ id: 1, name: "parent", parentArg: arg })

    const childRecord = { name: Effect.succeed("child"), extra: Effect.succeed(true) }
    const childEffect = Effect.succeed({ name: "child", extra: true })
    const childRecordFn = (arg: string) => ({ ...childRecord, childArg: Effect.succeed(arg) })
    const childEffectFn = (arg: string) => Effect.succeed({ name: "child", extra: true, childArg: arg })

    test("a record extended with a record", async () => {
        class Child extends Class.of(parentRecord).extend(childRecord) {}

        const make = Child.make()
        expect<Equal<typeof make, Effect.Effect<Child, never, never>>>(true).toBe(true)
        expect<Equal<Parameters<typeof Child.make>, []>>(true).toBe(true)

        const { id, name, extra } = await Effect.runPromise(make)
        expect([id, name, extra]).toEqual([1, "child", true])
    })

    test("a record extended with an effect", async () => {
        class Child extends Class.of(parentRecord).extend(childEffect) {}

        const make = Child.make()
        expect<Equal<typeof make, Effect.Effect<Child, never, never>>>(true).toBe(true)
        expect<Equal<Parameters<typeof Child.make>, []>>(true).toBe(true)

        const { id, name, extra } = await Effect.runPromise(make)
        expect([id, name, extra]).toEqual([1, "child", true])
    })

    test("a record extended with a function returning a record", async () => {
        class Child extends Class.of(parentRecord).extend(childRecordFn) {}

        const make = Child.make("arg")
        expect<Equal<typeof make, Effect.Effect<Child, never, never>>>(true).toBe(true)
        expect<Equal<Parameters<typeof Child.make>, [arg: string]>>(true).toBe(true)

        const { id, name, extra, childArg } = await Effect.runPromise(make)
        expect([id, name, extra, childArg]).toEqual([1, "child", true, "arg"])
    })

    test("a record extended with a function returning an effect", async () => {
        class Child extends Class.of(parentRecord).extend(childEffectFn) {}

        const make = Child.make("arg")
        expect<Equal<typeof make, Effect.Effect<Child, never, never>>>(true).toBe(true)
        expect<Equal<Parameters<typeof Child.make>, [arg: string]>>(true).toBe(true)

        const { id, name, extra, childArg } = await Effect.runPromise(make)
        expect([id, name, extra, childArg]).toEqual([1, "child", true, "arg"])
    })

    test("an effect extended with a record", async () => {
        class Child extends Class.of(parentEffect).extend(childRecord) {}

        const make = Child.make()
        expect<Equal<typeof make, Effect.Effect<Child, never, never>>>(true).toBe(true)
        expect<Equal<Parameters<typeof Child.make>, []>>(true).toBe(true)

        const { id, name, extra } = await Effect.runPromise(make)
        expect([id, name, extra]).toEqual([1, "child", true])
    })

    test("an effect extended with an effect", async () => {
        class Child extends Class.of(parentEffect).extend(childEffect) {}

        const make = Child.make()
        expect<Equal<typeof make, Effect.Effect<Child, never, never>>>(true).toBe(true)
        expect<Equal<Parameters<typeof Child.make>, []>>(true).toBe(true)

        const { id, name, extra } = await Effect.runPromise(make)
        expect([id, name, extra]).toEqual([1, "child", true])
    })

    test("an effect extended with a function returning a record", async () => {
        class Child extends Class.of(parentEffect).extend(childRecordFn) {}

        const make = Child.make("arg")
        expect<Equal<typeof make, Effect.Effect<Child, never, never>>>(true).toBe(true)
        expect<Equal<Parameters<typeof Child.make>, [arg: string]>>(true).toBe(true)

        const { id, name, extra, childArg } = await Effect.runPromise(make)
        expect([id, name, extra, childArg]).toEqual([1, "child", true, "arg"])
    })

    test("an effect extended with a function returning an effect", async () => {
        class Child extends Class.of(parentEffect).extend(childEffectFn) {}

        const make = Child.make("arg")
        expect<Equal<typeof make, Effect.Effect<Child, never, never>>>(true).toBe(true)
        expect<Equal<Parameters<typeof Child.make>, [arg: string]>>(true).toBe(true)

        const { id, name, extra, childArg } = await Effect.runPromise(make)
        expect([id, name, extra, childArg]).toEqual([1, "child", true, "arg"])
    })

    test("a function returning a record extended with a record", async () => {
        class Child extends Class.of(parentRecordFn).extend(childRecord) {}

        const make = Child.make("arg")
        expect<Equal<typeof make, Effect.Effect<Child, never, never>>>(true).toBe(true)
        expect<Equal<Parameters<typeof Child.make>, [arg: string]>>(true).toBe(true)

        const { id, name, extra, parentArg } = await Effect.runPromise(make)
        expect([id, name, extra, parentArg]).toEqual([1, "child", true, "arg"])
    })

    test("a function returning a record extended with an effect", async () => {
        class Child extends Class.of(parentRecordFn).extend(childEffect) {}

        const make = Child.make("arg")
        expect<Equal<typeof make, Effect.Effect<Child, never, never>>>(true).toBe(true)
        expect<Equal<Parameters<typeof Child.make>, [arg: string]>>(true).toBe(true)

        const { id, name, extra, parentArg } = await Effect.runPromise(make)
        expect([id, name, extra, parentArg]).toEqual([1, "child", true, "arg"])
    })

    test("a function returning a record extended with a function returning a record", async () => {
        class Child extends Class.of(parentRecordFn).extend(childRecordFn) {}

        const make = Child.make("arg")
        expect<Equal<typeof make, Effect.Effect<Child, never, never>>>(true).toBe(true)
        expect<Equal<Parameters<typeof Child.make>, [arg: string]>>(true).toBe(true)

        const { id, name, extra, parentArg, childArg } = await Effect.runPromise(make)
        expect([id, name, extra, parentArg, childArg]).toEqual([1, "child", true, "arg", "arg"])
    })

    test("a function returning a record extended with a function returning an effect", async () => {
        class Child extends Class.of(parentRecordFn).extend(childEffectFn) {}

        const make = Child.make("arg")
        expect<Equal<typeof make, Effect.Effect<Child, never, never>>>(true).toBe(true)
        expect<Equal<Parameters<typeof Child.make>, [arg: string]>>(true).toBe(true)

        const { id, name, extra, parentArg, childArg } = await Effect.runPromise(make)
        expect([id, name, extra, parentArg, childArg]).toEqual([1, "child", true, "arg", "arg"])
    })

    test("a function returning an effect extended with a record", async () => {
        class Child extends Class.of(parentEffectFn).extend(childRecord) {}

        const make = Child.make("arg")
        expect<Equal<typeof make, Effect.Effect<Child, never, never>>>(true).toBe(true)
        expect<Equal<Parameters<typeof Child.make>, [arg: string]>>(true).toBe(true)

        const { id, name, extra, parentArg } = await Effect.runPromise(make)
        expect([id, name, extra, parentArg]).toEqual([1, "child", true, "arg"])
    })

    test("a function returning an effect extended with an effect", async () => {
        class Child extends Class.of(parentEffectFn).extend(childEffect) {}

        const make = Child.make("arg")
        expect<Equal<typeof make, Effect.Effect<Child, never, never>>>(true).toBe(true)
        expect<Equal<Parameters<typeof Child.make>, [arg: string]>>(true).toBe(true)

        const { id, name, extra, parentArg } = await Effect.runPromise(make)
        expect([id, name, extra, parentArg]).toEqual([1, "child", true, "arg"])
    })

    test("a function returning an effect extended with a function returning a record", async () => {
        class Child extends Class.of(parentEffectFn).extend(childRecordFn) {}

        const make = Child.make("arg")
        expect<Equal<typeof make, Effect.Effect<Child, never, never>>>(true).toBe(true)
        expect<Equal<Parameters<typeof Child.make>, [arg: string]>>(true).toBe(true)

        const { id, name, extra, parentArg, childArg } = await Effect.runPromise(make)
        expect([id, name, extra, parentArg, childArg]).toEqual([1, "child", true, "arg", "arg"])
    })

    test("a function returning an effect extended with a function returning an effect", async () => {
        class Child extends Class.of(parentEffectFn).extend(childEffectFn) {}

        const make = Child.make("arg")
        expect<Equal<typeof make, Effect.Effect<Child, never, never>>>(true).toBe(true)
        expect<Equal<Parameters<typeof Child.make>, [arg: string]>>(true).toBe(true)

        const { id, name, extra, parentArg, childArg } = await Effect.runPromise(make)
        expect([id, name, extra, parentArg, childArg]).toEqual([1, "child", true, "arg", "arg"])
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

describe("Class utilities", () => {
    test("isClass recognizes effect classes only", async () => {
        class Job extends Class.of({ id: Effect.succeed(1) }) {}
        class Plain {}

        expect(Class.isClass(Job)).toBe(true)
        expect(Class.isClass(Class.Root)).toBe(true)
        expect(Class.isClass(Plain)).toBe(false)
        expect(Class.isClass(await Effect.runPromise(Job.make()))).toBe(false)
        expect(Class.isClass(undefined)).toBe(false)
    })

    test("classes and instances can be piped", async () => {
        class Job extends Class.of({ id: Effect.succeed(1) }) {}

        const job = await Effect.runPromise(Job.pipe((self) => self.make()))
        expect(job).toBeInstanceOf(Job)
        expect(job.pipe((self) => self.id, (id) => id + 1)).toBe(2)
    })
})
