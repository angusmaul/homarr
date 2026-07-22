import { db } from "@homarr/db";

export const getCurrentOnboardingStepAsync = async () => {
  const value = await db.query.onboarding.findFirst();
  if (!value) return { current: "start" as const, previous: null };

  return { current: value.step, previous: value.previousStep };
};
