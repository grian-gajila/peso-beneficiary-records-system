export type ProgramRecordValidationIssue =
  | { field: 'address'; message: string }
  | { field: 'details'; detailKey: string; message: string };

const requiredDetails: Record<string, readonly string[] | undefined> = {
  RECRUITMENT_ACTIVITY: ['Type of requirement', 'Agency', 'Job applied'],
  LIVELIHOOD: ['Type of livelihood', 'Grant amount'],
  EDUCATIONAL_ASSISTANCE: ['Year level', 'Course'],
};

export function validateProgramRecordFields(
  program: string,
  address: string,
  details: Record<string, string>,
): ProgramRecordValidationIssue[] {
  const requiredFields = requiredDetails[program];
  if (!requiredFields) return [];

  const issues: ProgramRecordValidationIssue[] = [];
  if (!address.trim()) {
    issues.push({
      field: 'address',
      message: 'Address is required.',
    });
  }

  for (const field of requiredFields) {
    if (!details[field]?.trim()) {
      issues.push({
        field: 'details',
        detailKey: field,
        message: `${field} is required.`,
      });
    }
  }

  if (program === 'LIVELIHOOD' && details['Grant amount']?.trim()) {
    const amount = details['Grant amount'].trim();
    const numericAmount = Number(amount);
    if (
      !/^\d+(?:\.\d{1,2})?$/.test(amount) ||
      !Number.isFinite(numericAmount) ||
      numericAmount <= 0
    ) {
      issues.push({
        field: 'details',
        detailKey: 'Grant amount',
        message:
          'Grant amount must be a positive number with up to two decimal places.',
      });
    }
  }

  return issues;
}
