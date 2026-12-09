import { describe, expect, it } from "vitest";
import { settingsProblem } from "./settings-problem.js";

describe("settingsProblem", () => {
  it("says what is wrong and where, and keeps the file for the button", () => {
    expect(settingsProblem("parsing /Users/me/.cedia/settings.json: EOF while parsing a value at line 1 column 23")).toEqual({
      path: "/Users/me/.cedia/settings.json",
      message: "settings.json can't be read (line 1, column 23): EOF while parsing a value. Runs fail until it's fixed.",
    });
  });

  it("says when the file or its desktop key is not an object", () => {
    expect(settingsProblem("`desktop` in /h/settings.json is not an object")).toEqual({
      path: "/h/settings.json",
      message: 'settings.json can\'t be read: its "desktop" key isn\'t an object. Runs fail until it\'s fixed.',
    });
    expect(settingsProblem("/h/settings.json is not a JSON object").message).toBe("settings.json can't be read: it isn't a JSON object. Runs fail until it's fixed.");
  });

  it("passes on what it can't place", () => {
    expect(settingsProblem("reading the file: permission denied")).toEqual({
      message: "Cedian can't read cedia's settings: reading the file: permission denied. Runs fail until it's fixed.",
    });
  });
});
