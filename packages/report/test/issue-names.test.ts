// A warning about the files is named in words an owner uses, never by the engine's own code for it.
import { expect, it } from "vitest";
import { issueName } from "../src/labels.ts";

it("names a known kind in plain words, and any other without underscores", () => {
  expect(issueName("unit_error")).toBe("Values in another unit");
  expect(issueName("something_new")).toBe("Something new");
});
