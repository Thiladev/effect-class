# effect-classes

`effect-classes` provides helpers for using TypeScript class syntax with [Effect](https://effect.website/).

## Installation

The package requires Effect 4.

```sh
bun add effect-classes effect@^4
```

## Consumer

`Consumer` helps you build classes with effectful fields and lifecycles.

Extend `Consumer.uses({...})` with a record of service tags and Effects. The resulting class has a static `make()` Effect that resolves those inputs, installs the results as readonly fields during construction, and runs the optional public `[Consumer.init]()` hook once per instance.

This mimics the dependency injection pattern common in object-oriented code. The class declares which services it needs, and `make()` resolves them from the Effect context.

### Example

`Countdown` captures the built-in clock and creates a fresh completion signal. Its init hook starts a three-second timer that is cancelled if the scope closes early. The program supplies a test clock so it can advance time immediately.

```ts
import { Clock, Deferred, Duration, Effect } from "effect"
import { TestClock } from "effect/testing"
import { Consumer } from "effect-classes"

class Countdown extends Consumer.uses({
    clock: Clock.Clock,
    done: Deferred.make<void>(),
}) {
    [Consumer.init]() {
        return Effect.forkScoped(
            this.clock.sleep(Duration.seconds(3)).pipe(
                Effect.andThen(Deferred.succeed(this.done, undefined)),
            ),
            { startImmediately: true },
        )
    }

    readonly wait = Deferred.await(this.done)
}

const program = Effect.gen(function*() {
    const countdown = yield* Countdown.make()
    yield* TestClock.adjust("3 seconds")
    yield* countdown.wait
    yield* Effect.log("Go!")
}).pipe(
    Effect.scoped,
    Effect.provide(TestClock.layer()),
)

const result = await Effect.runPromise(program)
```

Errors and requirements from the fields and init hook appear in the type of `make()`. In this example, `Effect.scoped` supplies the scope needed by `Effect.forkScoped`.

Use `Parent.with({...})` to add effectful fields in a subclass. If you already have the resolved values, `new Class({...})` injects them directly and skips the hook.

### With `Effect.fn`

```ts
class UserRepo extends Consumer.uses({
    db: Db,
    hits: Ref.make(0),
}) {
    readonly [Consumer.init] = Effect.fn("UserRepo.init")({ self: this }, function*() {
        yield* Effect.log("UserRepo ready")
        yield* Effect.addFinalizer(() => Effect.log("UserRepo cleaned up"))
    })

    readonly findById = Effect.fn("UserRepo.findById")({ self: this }, function*(id: string) {
        yield* Ref.update(this.hits, (n) => n + 1)
        return yield* this.db.find(id)
    })

    readonly stats = Ref.get(this.hits).pipe(
        Effect.map((hits) => ({ hits })),
    )
}
```

### Build a service from a class

One especially useful application of `Consumer` is writing Effect service implementations as classes. A closure-based service factory returns functions that close over shared dependencies and state. With a class, those values become fields that methods access through `this`, and `Layer.effect` can build the service directly from `make()`.

```ts
import { Context, Layer } from "effect"

class UserRepoService extends Context.Service<
    UserRepoService,
    Pick<UserRepo, "findById" | "stats">
>()("example/UserRepo") {}

const UserRepoLive = Layer.effect(UserRepoService, UserRepo.make())
```

`UserRepoLive` requires `Db` and supplies the scope for the repository’s cleanup hook.
