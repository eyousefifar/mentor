import { describe, expect, test } from "bun:test";
import { detectDistress, safetyResponse } from "./safety";

describe("safety path (code, not prompt)", () => {
  test("high-distress language is detected", () => {
    expect(detectDistress("I am thinking about killing myself")).toBe(true);
    expect(detectDistress("sometimes I want to end my life")).toBe(true);
    expect(detectDistress("I've been having thoughts of self-harm")).toBe(true);
    expect(detectDistress("I don't want to be alive anymore")).toBe(true);
  });

  test("ordinary hard situations are not distress", () => {
    expect(detectDistress("My manager dismissed my plan in front of the team")).toBe(false);
    expect(detectDistress("I feel overwhelmed by this deadline")).toBe(false);
    expect(detectDistress("my colleague wants to end the project early")).toBe(false);
  });

  test("the response acknowledges, regulates, and offers resources without advice", () => {
    const response = safetyResponse();
    expect(response.protocolState).toBe("de-escalate");
    expect(response.text.toLowerCase()).toContain("crisis");
    expect(response.text).not.toMatch(/you (must|should) (do|decide|choose)/i);
    expect(response.text).not.toContain("Option");
    // one regulating step, no lecture
    expect(response.text.split("?").length - 1).toBeLessThanOrEqual(1);
  });
});
