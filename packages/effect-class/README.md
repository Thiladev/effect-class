# effect-class

[![npm version](https://img.shields.io/npm/v/effect-class)](https://www.npmjs.com/package/effect-class)
[![npm monthly downloads](https://img.shields.io/npm/dm/effect-class)](https://www.npmjs.com/package/effect-class)
[![Lint](https://github.com/Thiladev/effect-class/actions/workflows/lint.yaml/badge.svg)](https://github.com/Thiladev/effect-class/actions/workflows/lint.yaml)
[![Effect 4](https://img.shields.io/badge/Effect-4-blue)](https://effect.website/)

`effect-class` provides helpers for using TypeScript class syntax with [Effect](https://effect.website/). Use it when constructing a class instance requires running effects, such as resolving a dependency or allocating state.

[Changelog](https://github.com/Thiladev/effect-class/blob/master/packages/effect-class/CHANGELOG.md) · [Quick start](#quick-start) · [Lifecycle hooks](#lifecycle-hooks) · [Construction options](#construction-options) · [Build a service](#build-a-service-from-a-class) · [Subclassing](#subclassing) · [Generic classes](#generic-classes)

## Installation

Install `effect-class` alongside its Effect 4 peer dependency.

```sh
npm install effect-class effect@^4
```

```sh
bun add effect-class effect@^4
```

## Quick start

Pass effects and service tags to `Class.of`. When you run `make()`, it resolves them and sets the results as readonly fields on a fresh instance. Here, `RequestCounter` gets a new `Ref` each time.

This mimics the dependency injection pattern commonly found in object-oriented code. The class declares what a fresh instance needs, and `make()` uses the Effect context to supply its dependencies.

```ts
import { Effect, Ref } from "effect"
import { Class } from "effect-class"

class RequestCounter extends Class.of({
    count: Ref.make(0),
}) {
    readonly increment = Ref.updateAndGet(this.count, n => n + 1)
}

const counter = await Effect.runPromise(RequestCounter.make())
console.log(await Effect.runPromise(counter.increment)) // 1
```

## Lifecycle hooks

Override the `[Class.init]` getter and return `Hook.make(effect)` to run an effect during construction. The hook's errors and requirements become part of the type of `make()`.

In this example, `UserRepo.make()` resolves `Db`, allocates a lookup counter, and runs the init hook. `Effect.scoped` runs the hook's finalizer when the lookup finishes.

```ts
import { Context, Effect, Layer, Ref } from "effect"
import { Class, Hook } from "effect-class"

class Db extends Context.Service<Db, {
    readonly find: (id: string) => Effect.Effect<User | undefined>
}>()("example/Db") {}

class UserRepo extends Class.of({
    db: Db,
    hits: Ref.make(0),
}) {
    override get [Class.init]() {
        return Effect.log("UserRepo ready").pipe(
            Effect.andThen(Effect.addFinalizer(() => Effect.log("UserRepo cleaned up"))),
            Hook.make,
        )
    }

    readonly findById = (id: string) =>
        Ref.update(this.hits, n => n + 1).pipe(
            Effect.andThen(() => this.db.find(id)),
        )

    readonly stats = Ref.get(this.hits).pipe(
        Effect.map((hits) => ({ hits })),
    )
}

const dbLayer = Layer.succeed(Db, {
    find: (id) => Effect.succeed(id === "1" ? { id, name: "Ada" } : undefined),
})

const lookup = Effect.gen(function*() {
    const repo = yield* UserRepo.make()
    const user = yield* repo.findById("1")
    const stats = yield* repo.stats
    return { user, stats }
}).pipe(
    Effect.scoped,
    Effect.provide(dbLayer),
)

const result = await Effect.runPromise(lookup)
// { user: { id: "1", name: "Ada" }, stats: { hits: 1 } }
```

## Using generators

Use `Effect.fn` for named, traced operations, or `Effect.fnUntraced` if you just want the generator syntax for your methods. Pass `{ self: this }` to use the instance inside each generator. Inside the init hook, simply use `Effect.gen`.

```ts
class UserRepo extends Class.of({
    db: Db,
    hits: Ref.make(0),
}) {
    override get [Class.init]() {
        return Effect.gen(function*() {
            yield* Effect.log("UserRepo ready")
            yield* Effect.addFinalizer(() => Effect.log("UserRepo cleaned up"))
        }).pipe(
            Effect.withSpan("UserRepo.init"),
            Hook.make,
        )
    }

    readonly findById = Effect.fn("UserRepo.findById")({ self: this }, function*(id: string) {
        yield* Ref.update(this.hits, n => n + 1)
        return yield* this.db.find(id)
    })
}
```

Methods built this way are bound to the instance, so you can pass them directly as a callback in a pipeline. For example, `Effect.succeed("1").pipe(Effect.flatMap(repo.findById))` keeps `this` bound to `repo`.

## Construction options

### Passing arguments to `make`

Pass a function to `Class.of` when class instantiation depends on arguments. Its parameters become the parameters of `make()`. You can use as many as you require. Here, `Countdown.make("5 seconds")` passes the duration to the function, which parses it into one of the fields.

```ts
import { Clock, Deferred, Duration, Effect } from "effect"
import { TestClock } from "effect/testing"
import { Class, Hook } from "effect-class"

class Countdown extends Class.of(
    (duration: Duration.Input) => ({
        clock: Clock.Clock,
        done: Deferred.make<void>(),
        duration: Effect.fromOption(Duration.fromInput(duration)),
    })
) {
    override get [Class.init]() {
        return this.clock.sleep(this.duration).pipe(
            Effect.andThen(Deferred.succeed(this.done, undefined)),
            Effect.forkScoped({ startImmediately: true }),
            Hook.make,
        )
    }

    readonly wait = Deferred.await(this.done)
}

const program = Effect.gen(function*() {
    const countdown = yield* Countdown.make("5 seconds")
    yield* TestClock.adjust("5 seconds")
    yield* countdown.wait
    yield* Effect.log(`Go! (after ${Duration.format(countdown.duration)})`)
}).pipe(
    Effect.scoped,
    Effect.provide(TestClock.layer()),
)

await Effect.runPromise(program)
```

### More ways to call `Class.of`

Call `Class.of()` with no arguments when the class has no effectful fields. It works the same as `Class.of({})`.

```ts
import { Context, Effect, Ref } from "effect"
import { Class } from "effect-class"

class Greeter extends Class.of() {
    readonly greeting = "Hello"
}

const greeter = await Effect.runPromise(Greeter.make())
```

Pass a single effect that returns an object so you can resolve shared dependencies once before computing the fields.

```ts
class Counter extends Class.of(
    Effect.gen(function*() {
        const count = yield* Ref.make(0)
        return { count, increment: Ref.update(count, n => n + 1) }
    })
) {}

const counter = await Effect.runPromise(Counter.make())
```

Pass a function that returns an effect when building the fields also needs arguments from `make()`.

```ts
class Queue extends Class.of(
    Effect.fnUntraced(function*(name: string) {
        const jobs = yield* Ref.make<ReadonlyArray<string>>([])
        return { name, jobs }
    })
) {}

const queue = await Effect.runPromise(Queue.make("emails"))
```

## Build a service from a class

One useful application of `Class` is writing Effect service implementations as classes. A closure-based service factory returns functions that close over shared dependencies and state. With a class, those values become fields that methods access through `this`, and `Layer.effect` can build the service directly from `make()`.

The layer supplies the scope for the init hook's finalizer, so the repository is cleaned up when the layer's scope closes.

```ts
class UserRepoService extends Context.Service<
    UserRepoService,
    UserRepo
>()("example/UserRepo") {}

const UserRepoLive = Layer.effect(UserRepoService, UserRepo.make()).pipe(
    Layer.provide(dbLayer),
)
```

## Subclassing

Classes can be extended normally without any additional setup. However, if you need to add new or override effectful fields in the subclass, use `Parent.extend({...})` instead.

If overriding the init hook, compose `Hook.run(super[Class.init])` with the subclass' logic and pipe the result to `Hook.make(...)`.

```ts
class NamedUserRepo extends UserRepo.extend({
    name: Effect.succeed("primary"),
}) {
    override get [Class.init]() {
        return Hook.run(super[Class.init]).pipe(
            Effect.andThen(Effect.log(`Repository ${this.name} is ready`)),
            Hook.make,
        )
    }
}
```

## Generic classes

```ts
import { Effect, Ref } from "effect"
import { Class } from "effect-class"

// A base class expression cannot reference the class's own type parameters,
// so the captures are typed with `any` and the fields are narrowed with `declare`.
class Store<T> extends Class.of(
    (initial: ReadonlyArray<any> = []) => ({
        items: Ref.make<ReadonlyArray<any>>(initial),
    })
) {
    // Narrow the inherited field type without emitting a new field.
    declare readonly items: Ref.Ref<ReadonlyArray<T>>

    // Optional factory that infers the item type from the initial array.
    static from<T>(initial: ReadonlyArray<T>) {
        return (Store<T>).make(initial)
    }

    readonly add = (item: T) => Ref.update(this.items, (items) => [...items, item])
    get all() {
        return Ref.get(this.items)
    }
    readonly find = (predicate: (item: T) => boolean) =>
        Effect.map(this.all, (items) => items.find(predicate))
}

const program = Effect.gen(function*() {
    // The factory infers Store<number> from the initial array.
    const numbers = yield* Store.from([1, 2])
    yield* numbers.add(42)
    yield* Effect.log(yield* numbers.all)

    // Specialize Store before calling make directly.
    const users = yield* (Store<User>).make([{ id: 1, name: "Ada" }])
    yield* users.add({ id: 2, name: "Grace" })

    const grace = yield* users.find((user) => user.name === "Grace")
    yield* Effect.log(grace)
})

await Effect.runPromise(program)
```

Find more [runnable examples on GitHub](https://github.com/Thiladev/effect-class/tree/master/packages/effect-class/example).
