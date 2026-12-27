# effect-class

## 0.2.0

### Minor Changes

- **Breaking:** `make` no longer takes the instance type as its type argument. Specialize the class instead:

  ```ts
  // Before
  Store.make<Store<User>>(users)

  // After
  ;(Store<User>).make(users)
  ```

- When `extend` merges two specs that take arguments, an argument is now optional only if both specs allow omitting it.
- Add the `Class.Class.SourceEffects` type.
- Add API documentation with examples to `Class` and `Hook`.

### Patch Changes

- Install symbol-keyed fields on instances. They were previously dropped.
- Fix error and service inference for specs whose branches return different effects.
