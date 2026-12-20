import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { withTransactionAsync } from "./sqlite-transaction";

it("rejects nested async work without rolling back the caller's transaction", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE records (n INTEGER)");
    await withTransactionAsync(db, async () => {
      db.exec("INSERT INTO records VALUES (1)");
      await expect(withTransactionAsync(db, async () => db.exec("INSERT INTO records VALUES (2)"))).rejects.toThrow(
        "cannot run inside",
      );
      expect(db.isTransaction).toBe(true);
      db.exec("INSERT INTO records VALUES (3)");
    });
    expect(
      db
        .prepare("SELECT n FROM records ORDER BY n")
        .all()
        .map((row) => row.n),
    ).toEqual([1, 3]);
  } finally {
    db.close();
  }
});
