import { createServerFn } from "@tanstack/react-start";
import { privacyOfficer } from "./privacy";

/** Coordonnées publiques du responsable (variables serveur) ; null tant qu'elles ne sont pas remplies. */
export const getPrivacyOfficer = createServerFn({ method: "GET" }).handler(async () =>
  privacyOfficer(process.env),
);
