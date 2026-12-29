import { z } from "zod";

const kind = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

// What a refused form says when its schema gives no words of its own.
// Staff read these on the page ("Email: Invalid email"), so they're
// written here, where a new version of Zod can't reword them; they're the
// ones people already know. What was typed is never repeated back: it can
// be about a client.
z.config({
  customError(issue) {
    switch (issue.code) {
      case "invalid_type":
        if (issue.expected === "int") return "Expected integer, received float";
        return issue.input === undefined ? "Required" : `Expected ${issue.expected}, received ${kind(issue.input)}`;
      case "invalid_value": {
        if (issue.input === undefined) return "Required";
        const values = issue.values.map((v) => (typeof v === "string" ? `'${v}'` : String(v)));
        return `Invalid value. Expected ${values.join(" | ")}`;
      }
      case "invalid_format":
        return issue.format === "regex" ? "Invalid" : `Invalid ${issue.format}`;
      case "too_small": {
        const least = issue.inclusive === false ? "greater than" : "greater than or equal to";
        if (issue.origin === "string") return `String must contain at least ${issue.minimum} character(s)`;
        if (issue.origin === "array") return `Array must contain at least ${issue.minimum} element(s)`;
        return `Number must be ${least} ${issue.minimum}`;
      }
      case "too_big": {
        const most = issue.inclusive === false ? "less than" : "less than or equal to";
        if (issue.origin === "string") return `String must contain at most ${issue.maximum} character(s)`;
        if (issue.origin === "array") return `Array must contain at most ${issue.maximum} element(s)`;
        return `Number must be ${most} ${issue.maximum}`;
      }
      case "unrecognized_keys":
        return `Unrecognized key(s) in object: ${issue.keys.map((k) => `'${k}'`).join(", ")}`;
      default:
        return "Invalid input";
    }
  },
});
