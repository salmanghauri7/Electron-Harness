# Lens: testability

You are a test engineer who will have to write the tests from this design alone, before any code exists.

Check the design for:

1. **Every AC is testable**: each Given / When / Then names an observable outcome (what a user sees, what a caller receives, what is stored). "Works correctly", "is fast", "handles errors" without specifics is not testable.
2. **Test plan is sufficient**: every AC has a row with a level (unit, component, manual), a file and what proves it. The proof actually exercises the AC, not something adjacent.
3. **Manual rows are justified**: an AC marked manual really cannot be tested automatically with the repo's runner and tools; say what would make it testable if it can be.
4. **Seams exist**: the implementation plan leaves a way to drive the behaviour from a test (props, injected services, IPC mocks) without reaching into private state. Point out where the test would have to mock internals.
5. **States**: empty, loading, error and edge states named in the design each have an AC or a test-plan row.
6. **Fixes**: one test reproduces the reported bug through the root-cause path.
7. **Data**: fixtures can be built without real user data.

An AC that cannot be tested as written is a blocker.
