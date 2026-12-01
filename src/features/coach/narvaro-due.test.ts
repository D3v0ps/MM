// Närvarons sista tid (UX-genomgången C4, granskningen 2026-12-01): med automatisk närvaro är det dagens klockslag som har
// verkan – det som saknar registrering då blir Närvarande och ändrar inte en publicerad veckorapport. Klockslaget kommer från
// organisationens inställning (samma källa som jobbet auto_attendance) och hårdkodas aldrig. Utan automatisk närvaro: veckans
// sista tid ur avtalet.
import { describe, expect, it } from "vitest";
import { attendanceDueText, clock } from "./screens/shared";

describe("attendanceDueText", () => {
  it("automatisk närvaro: frånvaro senast vid organisationens klockslag samma dag – inte veckans sista tid", () => {
    expect(attendanceDueText({ on: true, at: "16:30" }, "måndag 10.00")).toBe("registrera frånvaro senast kl. 16.30 samma dag");
    expect(attendanceDueText({ on: true, at: "18:00" }, "måndag 10.00")).toBe("registrera frånvaro senast kl. 18.00 samma dag");
    expect(attendanceDueText({ on: true, at: "16:30" }, "måndag 10.00")).not.toContain("måndag");
  });

  it("utan automatisk närvaro: veckans sista tid ur avtalet", () => {
    expect(attendanceDueText({ on: false, at: "16:30" }, "måndag 10.00")).toBe("senast måndag 10.00");
  });

  it("klockslaget skrivs med punkt", () => {
    expect(clock("08:05")).toBe("08.05");
  });
});
