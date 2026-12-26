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

    test("symbol fields are resolved and installed as readonly properties", async () => {
        const key = Symbol("id")
        class FromRecord extends Class.of({ [key]: Effect.succeed(1) }) {}
        class FromEffect extends Class.of(Effect.succeed({ [key]: 2 })) {}

        const record = await Effect.runPromise(FromRecord.make())
        const effect = await Effect.runPromise(FromEffect.make())
        const direct = new FromRecord({ [key]: 3 })

        expect([record[key], effect[key], direct[key]]).toEqual([1, 2, 3])
        expect(Reflect.set(record, key, 4)).toBe(false)
        expect(Reflect.deleteProperty(record, key)).toBe(false)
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

    test("explicit capture types require a matching specification", async () => {
        type Named = { name: Effect.Effect<string> }
        class Parent extends Class.of({ id: Effect.succeed(1) }) {}

        // @ts-expect-error A type argument alone cannot supply a capture.
        void Class.of<Named>()
        // @ts-expect-error An extension must supply the declared captures too.
        void Parent.extend<typeof Parent, Named>()

        const spec = { name: Effect.succeed("Ada") }
        const User = Class.of<Named>(spec)
        const Child = Parent.extend<typeof Parent, Named>(spec)
        expect((await Effect.runPromise(User.make())).name).toBe("Ada")
        expect((await Effect.runPromise(Child.make())).name).toBe("Ada")
    })

    test("no argument is the same as an empty record", async () => {
        const Empty = Class.of()
        const EmptyRecord = Class.of({})
        expect<Equal<typeof Empty, typeof EmptyRecord>>(true).toBe(true)

        class Job extends Class.of() {
            readonly label = "job"
        }
        class Child extends Job.extend({ id: Effect.succeed(1) }) {}

        const make = Job.make()
        expect<Equal<typeof make, Effect.Effect<Job, never, never>>>(true).toBe(true)
        expect((await Effect.runPromise(make)).label).toBe("job")

        const child = await Effect.runPromise(Child.make())
        expect([child.label, child.id]).toEqual(["job", 1])
    })
})

describe("Class.of with a function returning a record", () => {
    test("make keeps errors and services from distinct branches of a union", () => {
        const invalid = { error: Effect.fail("invalid") }
        const valid = { settings: Settings }
        class Job extends Class.of((ok: boolean) => ok ? valid : invalid) {}
        class Child extends Job.extend({ error: Effect.fail(404) }) {}

        const job = Job.make(true)
        const child = Child.make(false)
        expect<Equal<typeof job, Effect.Effect<Job, string, Settings>>>(true).toBe(true)
        expect<Equal<typeof child, Effect.Effect<Child, number, Settings>>>(true).toBe(true)
    })

    test("make passes its arguments to the function", async () => {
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
    test("the returned object's properties become readonly fields", async () => {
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

    test("accepts a service key", async () => {
        class Job extends Class.of(Settings) {}

        const make = Job.make()
        expect<Equal<typeof make, Effect.Effect<Job, never, Settings>>>(true).toBe(true)

        const job = await Effect.runPromise(make.pipe(Effect.provideService(Settings, { prefix: "job" })))
        expect(job.prefix).toBe("job")
    })

    test("rejects an effect that does not return an object", () => {
        // @ts-expect-error A number has no properties to install.
        void Class.of(Effect.succeed(1))
    })
})

describe("Class.of with a function returning an effect", () => {
    test("make passes its arguments to the function", async () => {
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

    test("record + record: the overridden parent effect does not run", async () => {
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

    test("record + record: make does not have the error of an overridden parent effect", async () => {
        const parentId: Effect.Effect<number, "parent failed"> = Effect.fail("parent failed")

        class Parent extends Class.of({ id: parentId }) {}
        class Child extends Parent.extend({ id: Effect.succeed(1) }) {}

        const make = Child.make()
        expect<Equal<typeof make, Effect.Effect<Child, never, never>>>(true).toBe(true)
        expect((await Effect.runPromise(make)).id).toBe(1)
    })

    test("effect + record: the parent runs first and the child's fields win", async () => {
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

    test("record + effect: the overridden parent effect still runs", async () => {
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

    test("make has the errors and services of both parent and child", async () => {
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

    test("child can take arguments when the parent takes none", async () => {
        class Parent extends Class.of(Effect.succeed({ id: 1 })) {}
        class Child extends Parent.extend((name: string) => ({ name: Effect.succeed(name) })) {}

        expect<Equal<Parameters<typeof Child.make>, [name: string]>>(true).toBe(true)
        const child = await Effect.runPromise(Child.make("child"))
        expect([child.id, child.name]).toEqual([1, "child"])
    })

    test("child can take fewer arguments than the parent", async () => {
        class Parent extends Class.of((name: string, size: number) => ({
            name: Effect.succeed(name),
            size: Effect.succeed(size),
        })) {}
        class Child extends Parent.extend((name: string) => Effect.succeed({ label: `child-${name}` })) {}

        expect<Equal<Parameters<typeof Child.make>, [name: string, size: number]>>(true).toBe(true)
        const child = await Effect.runPromise(Child.make("resize", 3))
        expect([child.name, child.size, child.label]).toEqual(["resize", 3, "child-resize"])
    })

    test("child can add required arguments", async () => {
        class Parent extends Class.of((name: string) => ({ name: Effect.succeed(name) })) {}
        class Child extends Parent.extend((name: string, size: number) => ({
            label: Effect.succeed(`${name}-${size}`),
        })) {}
        class GrandChild extends Child.extend((_name: string, _size: number, urgent: boolean) =>
            Effect.succeed({ urgent })
        ) {}

        expect<Equal<Parameters<typeof Child.make>, [name: string, size: number]>>(true).toBe(true)
        expect<Equal<Parameters<typeof GrandChild.make>, [_name: string, _size: number, urgent: boolean]>>(true).toBe(true)
        // @ts-expect-error The argument added by the child is required.
        void Child.make("resize")

        const instance = await Effect.runPromise(GrandChild.make("resize", 3, true))
        expect([instance.name, instance.label, instance.urgent]).toEqual(["resize", "resize-3", true])
    })

    test("child can add optional arguments", () => {
        class Parent extends Class.of((name: string) => ({ name: Effect.succeed(name) })) {}
        class Child extends Parent.extend((_name: string, size?: number) => ({ size: Effect.succeed(size) })) {}

        expect<Equal<Parameters<typeof Child.make>, [_name: string, size?: number]>>(true).toBe(true)
    })

    test("an optional child argument cannot weaken a required parent argument", () => {
        class Parent extends Class.of((name: string) => ({ name: Effect.succeed(name) })) {}
        class Child extends Parent.extend((name?: string) => ({ copy: Effect.succeed(name) })) {}
        class Longer extends Parent.extend((_name?: string, size?: number) => ({ size: Effect.succeed(size) })) {}

        expect<Equal<Parameters<typeof Child.make>, [name: string]>>(true).toBe(true)
        expect<Equal<Parameters<typeof Longer.make>, [name: string, size?: number]>>(true).toBe(true)
        // @ts-expect-error The parent still requires a name.
        void Child.make()
        // @ts-expect-error An optional size does not make the name optional.
        void Longer.make(undefined, 1)
    })

    test("a shorter child can require an optional parent argument", () => {
        class Parent extends Class.of((name?: string, size?: number) => Effect.succeed({ name, size })) {}
        class Child extends Parent.extend((name: string) => Effect.succeed({ label: name })) {}
        class Optional extends Parent.extend((name?: string) => Effect.succeed({ label: name })) {}

        expect<Equal<Parameters<typeof Child.make>, [name: string, size?: number]>>(true).toBe(true)
        expect<Equal<Parameters<typeof Optional.make>, [name?: string, size?: number]>>(true).toBe(true)
    })

    test("a rest parameter preserves required arguments and narrows the remaining values", () => {
        class Parent extends Class.of((name: string, ...tags: string[]) => Effect.succeed({ name, tags })) {}
        class Child extends Parent.extend((...args: ("a" | "b")[]) => Effect.succeed({ args })) {}

        expect<Equal<Parameters<typeof Child.make>, [name: "a" | "b", ...tags: ("a" | "b")[]]>>(true).toBe(true)
    })

    test("child without arguments keeps the parent's optional arguments", () => {
        class Parent extends Class.of((name?: string) => ({ name: Effect.succeed(name) })) {}
        class Child extends Parent.extend(() => ({ extra: Effect.succeed(true) })) {}

        expect<Equal<Parameters<typeof Child.make>, [name?: string]>>(true).toBe(true)
    })

    test("child can narrow the type of a parent argument", () => {
        class Parent extends Class.of((id: string | number) => ({ id: Effect.succeed(id) })) {}
        class Child extends Parent.extend((id: number) => ({ next: Effect.succeed(id + 1) })) {}

        expect<Equal<Parameters<typeof Child.make>, [id: number]>>(true).toBe(true)
    })

    test("make keeps the parent's argument type when the child accepts a wider one", () => {
        class Parent extends Class.of((name: string) => ({ name: Effect.succeed(name) })) {}
        class Child extends Parent.extend((name: string | number) => ({ copy: Effect.succeed(name) })) {}

        expect<Equal<Parameters<typeof Child.make>, [name: string]>>(true).toBe(true)
    })

    test("child cannot change the type of a parent argument to an incompatible one", () => {
        class Parent extends Class.of((name: string) => ({ name: Effect.succeed(name) })) {}

        // @ts-expect-error The parent's first argument is a string, not a number.
        void Parent.extend((size: number) => ({ size: Effect.succeed(size) }))
        // @ts-expect-error The parent's first argument is a string, not a number.
        void Parent.extend((size: number, count: number) => Effect.succeed({ total: size * count }))
    })

    test("child cannot override a field with an incompatible type", () => {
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

    test("no argument is the same as an empty record", async () => {
        class FromRecord extends Class.of({ settings: Settings }) {}
        class FromEffect extends Class.of(Effect.succeed({ id: 1 })) {}
        class FromFunction extends Class.of((name: string) => ({ name: Effect.succeed(name) })) {}

        const Extended = FromRecord.extend()
        const ExtendedWithRecord = FromRecord.extend({})
        expect<Equal<typeof Extended, typeof ExtendedWithRecord>>(true).toBe(true)

        class RecordChild extends FromRecord.extend() {
            readonly label = this.settings.prefix
        }
        class EffectChild extends FromEffect.extend() {}
        class FunctionChild extends FromFunction.extend() {}

        const make = RecordChild.make()
        expect<Equal<typeof make, Effect.Effect<RecordChild, never, Settings>>>(true).toBe(true)
        expect<Equal<Parameters<typeof FunctionChild.make>, [name: string]>>(true).toBe(true)

        const child = await Effect.runPromise(make.pipe(Effect.provideService(Settings, { prefix: "job" })))
        expect(child).toBeInstanceOf(FromRecord)
        expect(child.label).toBe("job")
        expect((await Effect.runPromise(EffectChild.make())).id).toBe(1)
        expect((await Effect.runPromise(FunctionChild.make("resize"))).name).toBe("resize")
    })
})

describe("Class.extend with object arguments", () => {
    class Parent extends Class.of((options: { a: string }) => ({ a: Effect.succeed(options.a) })) {}
    class OptionalParent extends Class.of((options: { a: string, c?: boolean }) => ({
        a: Effect.succeed(options.a),
        c: Effect.succeed(options.c),
    })) {}

    test("child can add a required property", async () => {
        class Child extends Parent.extend((options: { a: string, b: number }) => ({ b: Effect.succeed(options.b) })) {}

        // @ts-expect-error `b` is required.
        void Child.make({ a: "x" })

        const child = await Effect.runPromise(Child.make({ a: "x", b: 1 }))
        expect([child.a, child.b]).toEqual(["x", 1])
    })

    test("child can add an optional property", async () => {
        class Child extends Parent.extend((options: { a: string, b?: number }) => ({ b: Effect.succeed(options.b) })) {}

        // @ts-expect-error `b` is a number.
        void Child.make({ a: "x", b: "1" })

        const child = await Effect.runPromise(Child.make({ a: "x", b: 1 }))
        expect([child.a, child.b]).toEqual(["x", 1])
        expect((await Effect.runPromise(Child.make({ a: "x" }))).b).toBeUndefined()
    })

    test("child can leave out the parent's optional property", async () => {
        class Child extends OptionalParent.extend((options: { a: string }) => ({ copy: Effect.succeed(options.a) })) {}

        // @ts-expect-error `c` is a boolean.
        void Child.make({ a: "x", c: "true" })

        const child = await Effect.runPromise(Child.make({ a: "x", c: true }))
        expect([child.a, child.c, child.copy]).toEqual(["x", true, "x"])
    })

    test("child can add a property without losing the parent's optional one", async () => {
        class Child extends OptionalParent.extend((options: { a: string, b: number }) => ({
            b: Effect.succeed(options.b),
        })) {}

        // @ts-expect-error `b` is required.
        void Child.make({ a: "x", c: true })

        const child = await Effect.runPromise(Child.make({ a: "x", b: 1, c: true }))
        expect([child.a, child.b, child.c]).toEqual(["x", 1, true])
        expect((await Effect.runPromise(Child.make({ a: "x", b: 1 }))).c).toBeUndefined()
    })

    test("child can add a property and another argument", async () => {
        class Child extends Parent.extend((options: { a: string, b?: number }, size: number) => ({
            b: Effect.succeed(options.b),
            size: Effect.succeed(size),
        })) {}

        const child = await Effect.runPromise(Child.make({ a: "x", b: 1 }, 2))
        expect([child.a, child.b, child.size]).toEqual(["x", 1, 2])
    })

    test("child must repeat the parent's required properties", () => {
        // @ts-expect-error `a` is missing.
        void Parent.extend((options: { b: number }) => ({ b: Effect.succeed(options.b) }))
    })

    test("child cannot change the type of a parent property to an incompatible one", () => {
        // @ts-expect-error `a` is a string in the parent.
        void Parent.extend((options: { a: number, b: number }) => ({ b: Effect.succeed(options.b) }))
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
    test("isClass is true only for classes made with Class", async () => {
        class Job extends Class.of({ id: Effect.succeed(1) }) {}
        class Plain {}

        expect(Class.isClass(Job)).toBe(true)
        expect(Class.isClass(Class.Root)).toBe(true)
        expect(Class.isClass(Plain)).toBe(false)
        expect(Class.isClass(await Effect.runPromise(Job.make()))).toBe(false)
        expect(Class.isClass(undefined)).toBe(false)
    })

    test("pipe works on classes and instances", async () => {
        class Job extends Class.of({ id: Effect.succeed(1) }) {}

        const job = await Effect.runPromise(Job.pipe((self) => self.make()))
        expect(job).toBeInstanceOf(Job)
        expect(job.pipe((self) => self.id, (id) => id + 1)).toBe(2)
    })
})
