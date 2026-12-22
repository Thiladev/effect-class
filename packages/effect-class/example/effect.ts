import { Context, Effect, Ref } from "effect"
import * as Class from "../src/Class.js"


class Config extends Context.Service<Config, {
    readonly prefix: string
    readonly firstId: number
}>()("example/Config") {}


// 1. A single effect that returns the fields, useful when they depend on each other
class IdGenerator extends Class.of(Effect.gen(function*() {
    const config = yield* Config
    const nextId = yield* Ref.make(config.firstId)    // depends on `config`
    return { prefix: config.prefix, nextId }
})) {
    readonly next = Ref.getAndUpdate(this.nextId, (n) => n + 1).pipe(
        Effect.map((id) => `${this.prefix}-${id}`),
    )
}


// 2. A function that returns such an effect: its parameters become those of `make`
class Queue extends Class.of(Effect.fnUntraced(function*(name: string, initial: ReadonlyArray<string>) {
    const ids = yield* IdGenerator.make()
    const jobs = yield* Ref.make(initial)
    yield* Effect.log(`Queue "${name}" created with ${initial.length} job(s)`)
    return { name, ids, jobs }
})) {
    readonly add = Effect.fn("Queue.add")({ self: this }, function*(job: string) {
        const id = yield* this.ids.next
        yield* Ref.update(this.jobs, (jobs) => [...jobs, job])
        return id
    })

    readonly all = Ref.get(this.jobs)
}


const program = Effect.gen(function*() {
    const queue = yield* Queue.make("emails", ["welcome"])
    yield* Effect.log(yield* queue.add("invoice"))     // job-100
    yield* Effect.log(yield* queue.add("reminder"))    // job-101
    yield* Effect.log(yield* queue.all)                // ["welcome", "invoice", "reminder"]
})

await program.pipe(
    Effect.provideService(Config, { prefix: "job", firstId: 100 }),
    Effect.runPromise,
)
