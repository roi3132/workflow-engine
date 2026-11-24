import type { SendEmailInputs, UpdateGrantStatusInputs } from "./types.ts";

// Mock only: no email is actually sent.
export async function sendEmail(
  inputs: SendEmailInputs,
): Promise<void> {
  console.log(
    `[Mock email] To: ${inputs.to}\nSubject: ${inputs.subject}\n${inputs.body}`,
  );
}

// Mock only: no grant is actually changed.
export async function updateGrantStatus(
  inputs: UpdateGrantStatusInputs,
): Promise<void> {
  console.log(
    `[Mock grant update] Grant: ${inputs.grantId}, new status: ${inputs.status}`,
  );
}
