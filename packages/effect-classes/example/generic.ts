import { Effect, Ref } from "effect"
import * as EffectClass from "../src/EffectClass.js"


// A base class expression cannot reference the class's own type parameters,
// so the captures are typed with `any` and the fields are narrowed with `declare`.
class Store<T> extends EffectClass.uses((initial: ReadonlyArray<any> = []) => ({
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
