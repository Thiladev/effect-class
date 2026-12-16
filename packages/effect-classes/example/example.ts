import { Context, Effect, Layer, Ref } from "effect"
import * as EffectClass from "../src/EffectClass.js"
import * as Hook from "../src/Hook.js"


interface User {
    readonly id: string
    readonly name: string
}

// A dependency, provided elsewhere
class Db extends Context.Service<Db, {
    readonly find: (id: string) => Effect.Effect<User | undefined>
}>()("example/Db") {}


class UserRepo extends EffectClass.uses({
    db: Db,               // a service key, resolved to the service
    hits: Ref.make(0),    // any Effect, resolved to its result
}) {
    // Runs once when the instance is built by `make`
    override get [EffectClass.init]() {
        return Hook.make(Effect.gen(function*() {
            yield* Effect.log("UserRepo ready")
            yield* Effect.addFinalizer(() => Effect.log("UserRepo cleaned up"))
        }).pipe(Effect.withSpan("UserRepo.init")))
    }

    readonly findById = Effect.fn("UserRepo.findById")({ self: this }, function*(id: string) {
        yield* Ref.update(this.hits, (n) => n + 1)
        return yield* this.db.find(id)
    })

    readonly stats = Ref.get(this.hits).pipe(Effect.map((hits) => ({ hits })))
}

class UserRepoService extends Context.Service<UserRepoService, UserRepo>()("example/UserRepo") {}


// Layers
const DbLive = Layer.succeed(Db, {
    find: (id) => Effect.succeed(id === "1" ? { id, name: "Ada" } : undefined),
})

const UserRepoLive = Layer.effect(UserRepoService, UserRepo.make()).pipe(
    Layer.provide(DbLive),
)


// Program
const program = Effect.gen(function*() {
    const repo = yield* UserRepoService
    yield* Effect.log(yield* repo.findById("1"))
    yield* Effect.log(yield* repo.findById("2"))
    yield* Effect.log(yield* repo.stats)
})

program.pipe(
    Effect.provide(UserRepoLive),
    Effect.runPromise,
)
