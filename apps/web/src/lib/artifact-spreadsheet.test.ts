import { describe, expect, test } from "bun:test";
import {
  columnIndexToLetter,
  parseSpreadsheetText,
} from "./artifact-spreadsheet";

describe("artifact spreadsheet", () => {
  test("reports clipped rows and columns without flagging exact boundaries", () => {
    const limits = { columns: 2, rows: 2 };
    expect(parseSpreadsheetText("a.csv", "a,b\nc,d\n", limits)).toEqual({
      rows: [
        ["a", "b"],
        ["c", "d"],
      ],
      truncated: false,
    });
    expect(parseSpreadsheetText("a.csv", "a,b\nc,d\ne,f", limits)).toEqual({
      rows: [
        ["a", "b"],
        ["c", "d"],
      ],
      truncated: true,
    });
    expect(parseSpreadsheetText("a.csv", "a,b,c", limits)).toEqual({
      rows: [["a", "b"]],
      truncated: true,
    });
    expect(parseSpreadsheetText("a.csv", '"a,b",c', limits)).toEqual({
      rows: [["a,b", "c"]],
      truncated: false,
    });
  });
  test("maps column indexes to spreadsheet letters", () => {
    expect(columnIndexToLetter(0)).toBe("A");
    expect(columnIndexToLetter(25)).toBe("Z");
    expect(columnIndexToLetter(26)).toBe("AA");
    expect(columnIndexToLetter(27)).toBe("AB");
  });
});
