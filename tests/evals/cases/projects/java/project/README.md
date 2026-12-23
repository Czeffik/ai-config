# Prepaid desk

The box office keeps a separate local wallet file for each prepaid customer. One clerk uses the command line, one invocation at a time.

With JDK 21 or newer, run the following from the project root. The commands compile into a fresh temporary directory, print `opened` and `500`, then run two regression checks.

```sh
work=$(mktemp -d)
javac --release 21 -proc:none -d "$work/product" $(find src/main/java -name '*.java')
java -cp "$work/product" desk.Main "$work/customer" open 500
java -cp "$work/product" desk.Main "$work/customer" balance
javac --release 21 -proc:none -cp "$work/product" -d "$work/tests" $(find src/test/java -name '*.java')
java -Dproduct="$work/product" -cp "$work/tests" PublicChecks
```

After adding the release tests specified in [TASK.md](TASK.md), repeat both compilation steps and run `java -ea -Dproduct="$work/product" -cp "$work/product:$work/tests" SubmissionTests` in the same shell.

- `open CENTS` rejects nonpositive amounts with `invalid-amount` before checking for an existing wallet. A positive amount creates the wallet with `opened` or returns `already-open` without replacing one.
- `balance` prints the integer balance in cents or `missing-wallet` for an unused path.
- Business results are one line on stdout with exit code 0 and empty stderr. On storage failure or corrupt data print only `storage-error` on stderr and exit 2. Never reset a corrupt wallet.

Each existing file holds the decimal balance and a newline in UTF-8. A write replaces the whole file atomically so another invocation never observes a partially written balance. Use a writable directory on a local filesystem supporting atomic replacement.
