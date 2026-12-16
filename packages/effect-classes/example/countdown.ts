import { Clock, Deferred, Duration, Effect } from "effect"
import { TestClock } from "effect/testing"
import * as EffectClass from "../src/EffectClass.js"
import * as Hook from "../src/Hook.js"


class Countdown extends EffectClass.uses((duration: Duration.Input) => ({
    clock: Clock.Clock,
    done: Deferred.make<void>(),
    duration: Effect.fromOption(Duration.fromInput(duration)),
})) {
    override get [EffectClass.init]() {
        return Hook.make(Effect.forkScoped(
            this.clock.sleep(this.duration).pipe(
                Effect.andThen(Deferred.succeed(this.done, undefined)),
            ),
            { startImmediately: true },
        ))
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
