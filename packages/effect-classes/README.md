# effect-classes

`effect-classes` provides helpers for using TypeScript class syntax with [Effect](https://effect.website/).

## Installation

The package requires Effect 4.

```sh
bun add effect-classes effect@^4
```

## EffectClass

`EffectClass` helps you build classes with effectful fields and lifecycles. Extend `EffectClass.uses({...})` with a record of effects and service tags. The resulting class has a static `make()` that acts as the class' constructor: it resolves the inputs and installs the results as readonly fields in the new instance.

Optionally declare a `[EffectClass.init]()` method if you need to add construction-time logic. Its error and requirements channels are reflected by those of `make()`.

This mimics the dependency injection pattern commonly found in object-oriented code. The class declares what a fresh instance needs, and `make()` resolves it from the Effect context.

### Example

When instantiated using `make()`, `UserRepo` captures the `Db` service and creates a fresh `Ref` to count lookups. The program supplies `Db` through the `dbLayer` layer and the `init` hook's scope using `Effect.scoped`.

```ts
import { Context, Effect, Layer, Ref } from "effect"
import { EffectClass } from "effect-classes"

interface User {
    readonly id: string
    readonly name: string
}

class Db extends Context.Service<Db, {
    readonly find: (id: string) => Effect.Effect<User | undefined>
}>()("example/Db") {}

const dbLayer = Layer.succeed(Db, {
    find: (id) => Effect.succeed(id === "1" ? { id, name: "Ada" } : undefined),
})

class UserRepo extends EffectClass.uses({
    db: Db,
    hits: Ref.make(0),
}) {
    override [EffectClass.init]() {
        return Effect.log("UserRepo ready").pipe(
            Effect.andThen(Effect.addFinalizer(() => Effect.log("UserRepo cleaned up"))),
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

Use `Effect.fn` for named, traced operations, or `Effect.fnUntraced` if you just want the generator syntax. Pass `{ self: this }` to use the instance inside each generator.

```ts
class UserRepo extends EffectClass.uses({
    db: Db,
    hits: Ref.make(0),
}) {
    override readonly [EffectClass.init] = Effect.fn("UserRepo.init")({ self: this }, function*() {
        yield* Effect.log("UserRepo ready")
        yield* Effect.addFinalizer(() => Effect.log("UserRepo cleaned up"))
    })

    readonly findById = Effect.fn("UserRepo.findById")({ self: this }, function*(id: string) {
        yield* Ref.update(this.hits, n => n + 1)
        return yield* this.db.find(id)
    })

    readonly stats = Ref.get(this.hits).pipe(
        Effect.map((hits) => ({ hits })),
    )
}
```

### Build a service from a class

One especially useful application of `EffectClass` is writing Effect service implementations as classes. A closure-based service factory returns functions that close over shared dependencies and state. With a class, those values become fields that methods access through `this`, and `Layer.effect` can build the service directly from `make()`.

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

Pass a function to `EffectClass.uses` when class instantiation depends on arguments. Its parameters become the parameters of `make()`. You can use as many as you require. Here, `Countdown.make("5 seconds")` passes the duration to the function, which parses it into one of the fields.

```ts
import { Clock, Deferred, Duration, Effect } from "effect"
import { TestClock } from "effect/testing"
import { EffectClass } from "effect-classes"

class Countdown extends EffectClass.uses(
    (duration: Duration.Input) => ({
        clock: Clock.Clock,
        done: Deferred.make<void>(),
        duration: Effect.fromOption(Duration.fromInput(duration)),
    })
) {
    override [EffectClass.init]() {
        return Effect.forkScoped(
            this.clock.sleep(this.duration).pipe(
                Effect.andThen(Deferred.succeed(this.done, undefined)),
            ),
            { startImmediately: true },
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

#### Arguments in the init hook

The init hook can also optionally access the same parameters as the function passed to `EffectClass.uses`. With `Countdown.make("5 seconds")`, the hook receives the original string as `duration`.

```ts
override [EffectClass.init](duration: Duration.Input) {
    const timer = this.clock.sleep(this.duration).pipe(
        Effect.andThen(Deferred.succeed(this.done, undefined)),
    )

    return Effect.log("Requested duration", duration).pipe(
        Effect.andThen(Effect.forkScoped(timer, { startImmediately: true })),
    )
}
```

### Subclassing

Classes can be extended normally without any additional setup. However, if you need to add new effectful fields to the subclass, use `Parent.with({...})` instead.

```ts
class NamedUserRepo extends UserRepo.with({
    name: Effect.succeed("primary"),
}) {}
```
