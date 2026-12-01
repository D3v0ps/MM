// Födelseåret ur personnumret (Karims beslut 2026-11-25). Bara påhittade nummer.
import { describe, expect, it } from "vitest";
import { birthYearFromPnr } from "./birth-year";

describe("birthYearFromPnr", () => {
  it("tolv siffror: året står i numret – med och utan bindestreck, mellanslag och andra streck", () => {
    expect(birthYearFromPnr("19900101-1234", 2027)).toBe(1990);
    expect(birthYearFromPnr("199001011234", 2027)).toBe(1990);
    expect(birthYearFromPnr("1990 01 01 - 1234", 2027)).toBe(1990);
    expect(birthYearFromPnr("19900101–1234", 2027)).toBe(1990);
    expect(birthYearFromPnr("20050630-1234", 2027)).toBe(2005);
    // Plus ändrar inte ett tolvsiffrigt nummer.
    expect(birthYearFromPnr("19200101+1234", 2027)).toBe(1920);
  });

  it("tio siffror: bindestreck = under 100 år (det senaste århundradet som inte ger ett år efter referensåret), plus = 100 år eller äldre", () => {
    expect(birthYearFromPnr("900101-1234", 2027)).toBe(1990);
    expect(birthYearFromPnr("9001011234", 2027)).toBe(1990);
    expect(birthYearFromPnr("050101-1234", 2027)).toBe(2005);
    expect(birthYearFromPnr("270101-1234", 2027)).toBe(2027);
    expect(birthYearFromPnr("280101-1234", 2027)).toBe(1928);
    expect(birthYearFromPnr("200101+1234", 2027)).toBe(1920);
    expect(birthYearFromPnr("100101+1234", 2027)).toBe(1910);
    // Referensåret avgör: samma nummer tolkas mot appens klocka, aldrig systemklockan.
    expect(birthYearFromPnr("260101-1234", 2025)).toBe(1926);
    expect(birthYearFromPnr("260101-1234", 2026)).toBe(2026);
  });

  it("samordningsnummer: dagen + 60", () => {
    expect(birthYearFromPnr("19900161-1234", 2027)).toBe(1990);
    expect(birthYearFromPnr("900191-1234", 2027)).toBe(1990);
    expect(birthYearFromPnr("19900231-1234", 2027)).toBeNull();
    expect(birthYearFromPnr("19900292-1234", 2027)).toBeNull();
  });

  it("ogiltig månad eller dag ger null – också skottdagen ett år som inte är skottår", () => {
    expect(birthYearFromPnr("19901301-1234", 2027)).toBeNull();
    expect(birthYearFromPnr("19900001-1234", 2027)).toBeNull();
    expect(birthYearFromPnr("19900100-1234", 2027)).toBeNull();
    expect(birthYearFromPnr("19900230-1234", 2027)).toBeNull();
    expect(birthYearFromPnr("20000229-1234", 2027)).toBe(2000);
    expect(birthYearFromPnr("19000229-1234", 2027)).toBeNull();
    expect(birthYearFromPnr("19960229-1234", 2027)).toBe(1996);
  });

  it("fel form, ett år efter referensåret eller orimligt gammalt ger null", () => {
    for (const v of ["", null, undefined, "abc", "1990-01-01", "19900101-123", "19900101-12345", "1990010112", "x19900101-1234"]) expect(birthYearFromPnr(v, 2027), String(v)).toBeNull();
    expect(birthYearFromPnr("20300101-1234", 2027)).toBeNull();
    expect(birthYearFromPnr("18500101-1234", 2027)).toBeNull();
  });
});
