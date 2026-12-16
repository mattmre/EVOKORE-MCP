/** Explicitly declared integration boundary; does not assume an external quality kit is installed. */
export const BHK_REFERENCE = Object.freeze({
  repository: "external-quality-kit",
  main_revision: "operator-configured",
  candidate_revision: "operator-configured",
  candidate_install_scope: "operator-configured",
  development_runtime: "external; outside default install",
});
export function bhkBoundary() {
  return { reference: BHK_REFERENCE, installed_contract: "operator-configured; not inferred",
    ownership: { state_routing_remediation: "EVOKORE", evidence_semantics: "BHK" },
    trait_assessment_role: "advisory-review", official_review_receipt: false,
    native_host_accepted: false, quality: "not-assessed", approval: "not-granted",
    supported_observation_contract: "legacy-tilldone-v1",
    v4_official_review: "requires trusted BHK controller and actual bounded-event producer; unavailable here" };
}
