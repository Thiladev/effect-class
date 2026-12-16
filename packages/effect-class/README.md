# effect-class

`effect-class` provides helpers for using TypeScript class syntax with [Effect](https://effect.website/).

## Installation

The package requires Effect 4.

```sh
bun add effect-class effect@^4
```

## Class

`Class` helps you build classes with effectful fields and lifecycles. Extend `Class.of({...})` with a record of effects and service tags. The resulting class gets a static `make()` that acts as the class' constructor: it resolves the effects and installs the result as readonly fields in the new instance.

Optionally override the `[Class.init]` getter if you need to add construction-time logic. `[Class.init]` should always return a `Hook`, built using `Hook.make(effect)`. Its error and requirements channels are reflected by those of `make()`.

This mimics the dependency injection pattern commonly found in object-oriented code. The class declares what a fresh instance needs, and `make()` resolves it from the Effect context.

### Example

When instantiated using `make()`, `UserRepo` captures the `Db` service and creates a fresh `Ref` to count lookups. The program supplies `Db` through the `dbLayer` layer and the `init` hook's scope using `Effect.scoped`.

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

### Using generators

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

### Build a service from a class

One especially useful application of `Class` is writing Effect service implementations as classes. A closure-based service factory returns functions that close over shared dependencies and state. With a class, those values become fields that methods access through `this`, and `Layer.effect` can build the service directly from `make()`.

```ts
class UserRepoService extends Context.Service<
    UserRepoService,
    UserRepo
>()("example/UserRepo") {}

const UserRepoLive = Layer.effect(UserRepoService, UserRepo.make()).pipe(
    Layer.provide(dbLayer),
)
```

`Layer.effect` supplies the scope for the init hooks's finalizer.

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

### Subclassing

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

### Generic classes

```ts
import { Effect, Ref } from "effect"
import { Class } from "effect-class"

// A base class expression cannot reference the class's own type parameters,
// so the captures are typed with `any` and the fields are narrowed with `declare`.
class Store<T> extends Class.of((initial: ReadonlyArray<any> = []) => ({
    items: Ref.make<ReadonlyArray<any>>(initial),
})) {
    // Narrowing with `declare` makes TypeScript treat `items` as declared here, so it
    // must only be read lazily (in closures or getters), not in a field initializer.
    declare readonly items: Ref.Ref<ReadonlyArray<T>>

    readonly add = (item: T) => Ref.update(this.items, (items) => [...items, item])
    get all() {
        return Ref.get(this.items)
    }
    readonly find = (predicate: (item: T) => boolean) =>
        Effect.map(this.all, (items) => items.find(predicate))
}

interface User {
    readonly id: number
    readonly name: string
}

const program = Effect.gen(function*() {
    // Pass the instance type explicitly, otherwise T is inferred as unknown
    const users = yield* Store.make<Store<User>>([{ id: 1, name: "Ada" }])
    yield* users.add({ id: 2, name: "Grace" })

    const grace = yield* users.find((user) => user.name === "Grace")
    yield* Effect.log(grace)

    const numbers = yield* Store.make<Store<number>>()
    yield* numbers.add(42)
    yield* Effect.log(yield* numbers.all)
})

await Effect.runPromise(program)
```
