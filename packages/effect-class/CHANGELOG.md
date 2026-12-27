# effect-class

## 0.2.1

### Patch Changes

- No library changes since 0.2.0.

## 0.2.0

### Minor Changes

- **Breaking:** if you call `make` on a generic class with a type argument, put the type on the class instead. `make` no longer accepts the instance type.
  
  ```ts
  // Given a generic class: class Store<T> extends Class.of(...) {}
  
  // Before
  const users = Store.make<Store<User>>([{ id: 1, name: "Ada" }])
  
  // After
  const users = (Store<User>).make([{ id: 1, name: "Ada" }])
  ```
  
  Also fixed:
  
  - Fields with symbol keys are now set on instances. They were silently dropped.
  - Error and service types are now correct when a spec returns different fields from different branches.
  - `make` arguments are now typed correctly on a class that extends another one taking arguments.
