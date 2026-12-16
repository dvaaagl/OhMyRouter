import { expect, test } from "vitest";
import { toCsv } from "../../src/features/overview/bulk-keys-dialog";

test("escapes quotes and neutralizes spreadsheet formulas", () => {
  expect(toCsv([["name", "key"], ['a"b,c', "omp-1"], ["=HYPERLINK(1)", "x"]])).toBe('"name","key"\r\n"a""b,c","omp-1"\r\n"\'=HYPERLINK(1)","x"');
});
