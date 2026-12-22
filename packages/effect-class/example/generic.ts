import { Effect, Ref } from "effect"
import * as Class from "../src/Class.js"


// A base class expression cannot reference the class's own type parameters,
// so the captures are typed with `any` and the fields are narrowed with `declare`.
class Store<T> extends Class.of((initial: ReadonlyArray<any> = []) => ({
    items: Ref.make<ReadonlyArray<any>>(initial),
})) {
    // Narrow the inherited field type without emitting a new field.
    declare readonly items: Ref.Ref<ReadonlyArray<T>>

    static from<T>(initial: ReadonlyArray<T>) {
        return Store.make<Store<T>>(initial)
    }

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
    const users = yield* Store.make<Store<User>>([{ id: 1, name: "Ada" }])
    yield* users.add({ id: 2, name: "Grace" })

    const grace = yield* users.find((user) => user.name === "Grace")
    yield* Effect.log(grace)

    const numbers = yield* Store.from([1, 2])
    yield* numbers.add(42)
    yield* Effect.log(yield* numbers.all)
})

await Effect.runPromise(program)
