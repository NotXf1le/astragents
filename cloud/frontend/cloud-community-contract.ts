import { requireRecord, requireNonNegativeInteger, requireFiniteNumber } from './cloud-validation';

export function parseBrowserAccountStats(value: unknown) {
  const stats = requireRecord(value, 'Account statistics are invalid.');
  return {
    completedCount: requireNonNegativeInteger(stats.completedCount, 'Published result count is invalid.'),
    consensusContributionCount: requireNonNegativeInteger(stats.consensusContributionCount, 'Support count is invalid.'),
    calibrationScore: requireFiniteNumber(stats.calibrationScore, 'Calibration score is invalid.'),
    rank: stats.rank === null ? null : requireNonNegativeInteger(stats.rank, 'Rank is invalid.'),
  };
}
