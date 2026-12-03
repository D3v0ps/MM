"use client";
// Kommunens vy (Miljonbemanning, Karims beslut 2026-12-02): bara läsning. Sidor som bara skriver (Beställ ny insats, Mina
// uppgifter) leder till portalens startsida i vyn – servern nekar ändå varje kommando (src/api/view-as.ts).
import type { ComponentType } from "react";
import { redirectScreen } from "@/shell/redirect";
import type { ScreenProps } from "@/shell/routes";
import { useReadOnly } from "@/shell/view-as";

const ToStart = redirectScreen("/portal");

/** Skärmen, eller vidare till startsidan i kommunens vy. */
export function writableOnly(Screen: ComponentType<ScreenProps>): ComponentType<ScreenProps> {
  function WritableOnly(props: ScreenProps) {
    const readOnly = useReadOnly();
    return readOnly ? <ToStart params={props.params} query={new URLSearchParams()} /> : <Screen {...props} />;
  }
  WritableOnly.displayName = `WritableOnly(${Screen.displayName ?? Screen.name})`;
  return WritableOnly;
}
