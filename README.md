# effect-classes

Write [Effect](https://effect.website) service implementations as classes.

The usual way to implement an Effect service is a `make` effect that yields its
dependencies, declares a pile of nested functions and returns an object. That is
fine for small services and gets tedious as they grow. `effect-classes` lets you
write the implementation as a class instead: dependencies are captured once and
become readonly fields, methods use `this`, helpers can be `private`, and the
service shape is inferred from the class.

```ts
import { Context, Effect, Layer, Ref } from "effect"
import { Consumer } from "effect-classes"

class UserRepoImpl extends Consumer.uses({
  sql: Sql,          // a service: resolved from the context
  hits: Ref.make(0)  // any Effect: run when the instance is made
}) {
  readonly findById = Effect.fn("UserRepo.findById")({ self: this }, function*(id: string) {
    yield* Ref.update(this.hits, (n) => n + 1)
    const rows = yield* this.sql.query(`select * from users where id = ${id}`)
    return this.toUser(rows[0])
  })

  private toUser(row: Row) {
    return { id: row.id, name: row.name }
  }
}

class UserRepo extends Context.Service<UserRepo, Consumer.Public<UserRepoImpl>>()("app/UserRepo") {}

const UserRepoLive = Layer.effect(UserRepo, UserRepoImpl.make())
//    ^? Layer<UserRepo, never, Sql>
```

Requires `effect` 4.

## Installation

```sh
bun add effect-classes
# or: npm install effect-classes / pnpm add effect-classes
```

## Guide

### Capturing dependencies

`Consumer.uses({ ... })` returns a base class. Each entry of the object becomes a
readonly field on instances:

- a **service key** (`Sql`) gives the service (`this.sql`),
- any **Effect** (`Ref.make(0)`, `Config.String("URL")`, `Effect.acquireRelease(...)`)
  gives its result, computed when the instance is made.

The fields are readonly in the types and at runtime (non-writable, non-configurable).
They are set before your field initializers run, so initializers can already use them.

### Making instances

`Impl.make()` is an Effect that resolves the captures and builds an instance of the
class it is called on. Its error and requirement types are inferred from what was
captured. Feed it to `Layer.effect`, or call it directly.

In tests you can skip Effect entirely and inject plain values:

```ts
const repo = new UserRepoImpl({ sql: fakeSql, hits: await Effect.runPromise(Ref.make(0)) })
```

### Methods

Write the public API as `Effect.fn` fields bound with `{ self: this }`:

```ts
readonly findById = Effect.fn("UserRepo.findById")({ self: this }, function*(id: string) {
  // `this` is the instance
})
```

They keep their tracing spans and survive destructuring
(`const { findById } = yield* UserRepo`). Ordinary `private` methods are fine for helpers.

### The service shape

`Consumer.Public<Impl>` is the type to give `Context.Service`: the public members of
the class, without the captured fields, the init hook, or `private`/`protected`
members. A test double only has to implement that shape:

```ts
const UserRepoTest = Layer.succeed(UserRepo, {
  findById: (id) => Effect.succeed({ id, name: "test" })
})
```

### Subclassing and `with`

`make` builds whichever class it is called on, so subclasses work as expected, and a
subclass can override a single method of a real implementation (a partial test
double, for instance).

To capture more in a subclass, extend `Parent.with({ ... })`:

```ts
class CachedUserRepoImpl extends UserRepoImpl.with({ cache: Cache }) {
  override readonly findById = ...  // this.cache, this.sql, this.hits are all here
}
// CachedUserRepoImpl.make(): Effect<CachedUserRepoImpl, never, Sql | Cache>
```

`with` keeps the parent's statics, works on abstract classes, and refuses a name the
parent already captured (in the types and at runtime).

### Setup: `Consumer.init`

Effectful setup (forking a background fiber, registering a finalizer, warming a
cache) goes in a method under the `Consumer.init` symbol. `make` runs it on the new
instance before returning it:

```ts
class UserRepoImpl extends Consumer.uses({ sql: Sql }) {
  [Consumer.init]() {
    return Effect.gen({ self: this }, function*() {
      yield* Effect.forkScoped(this.refreshLoop())
      yield* Effect.addFinalizer(() => Effect.log("UserRepo closed"))
    })
  }
  // ...
}
// UserRepoImpl.make(): Effect<UserRepoImpl, never, Sql | Scope>
```

- Its errors and requirements are added to `make()`'s type. When it uses a `Scope`,
  `Layer.effect` provides one: the layer's lifetime.
- It runs once per instance: calling it again replays the first outcome.
- It is left out of `Consumer.Public`, so services never expose it.
- A subclass extends it with `override [Consumer.init]() { return Effect.andThen(super[Consumer.init](), ...) }`.
  It can also be declared as a field (`[Consumer.init] = Effect.fn(...)(...)`), but then
  subclasses cannot call `super`.

Things to know:

- **Semicolons.** Without semicolons, a computed member right after a field is parsed
  as an index into the field's value:

  ```ts
  readonly a = () => "a"
  [Consumer.init]() { ... }   // parsed as  "a"[Consumer.init]() { ...  → syntax error
  ```

  Put `[Consumer.init]` first in the class body, or after a method.
- **Keep it public.** If it is `protected` or `private`, TypeScript cannot see its type
  from `make`, and its errors and requirements go untracked.
- **Overrides cannot widen it.** TypeScript requires an override to be compatible with
  the method it overrides, so a subclass's hook cannot add errors, requirements or a
  `Scope` the parent's hook does not have. Capture dependencies as fields instead of
  yielding them inside the hook, and if a base class is meant to be extended, declare
  its hook's return type wide enough, e.g. `[Consumer.init](): Effect.Effect<void, SetupError, Scope.Scope>`.

## Caveats

- `make` and `with` are statics of every consumer class: do not declare your own.
- A custom constructor must keep the `(fields)` signature and call `super(fields)`.
  Field initializers are usually enough.
- A field of your own cannot reuse the name of a captured field.

## Development

```sh
bun install
bun test           # runtime tests
bun run lint:tsc   # type checks, including the type-level tests
bun run lint:biome
bun run build
```
