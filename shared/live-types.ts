export const PACKET_SCHEMA_VERSION = '2.2' as const;
export const DETECTION_EVENT_RECONCILIATION_VERSION = 'ztf-detection-event-reconciliation-v2' as const;
export const DETECTION_SOURCE_LEDGER_VERSION = 'ztf-detection-source-ledger-v1' as const;

export type LivePhase =
  | 'checking_runtime'
  | 'waiting_for_schedule'
  | 'recovering'
  | 'scanning'
  | 'building_packet'
  | 'verifying_packet'
  | 'preparing_evidence'
  | 'analyzing'
  | 'finalizing'
  | 'persisting'
  | 'complete';

export type LiveNodeResult = 'LIKELY_ARTIFACT' | 'KNOWN_OBJECT' | 'WATCH' | 'FOLLOW_UP_CANDIDATE';

export interface SsoDisplayMarker {
  candid: string;
  canonical_identity: string;
  designation: string;
  x_fraction: number;
  y_fraction: number;
  on_frame: boolean;
  radial_residual_arcsec: number;
  uncertainty_arcsec: number | null;
  uncertainty_major_fraction: number | null;
  uncertainty_minor_fraction: number | null;
  uncertainty_angle_degrees: number | null;
  compatible: boolean;
}

export interface SsoDisplayEpoch {
  epoch_id: string;
  image_index: number;
  markers: SsoDisplayMarker[];
  omitted_marker_count: number;
}

export interface SsoDisplayOverlay {
  schema_version: 'sso-display-overlay-v1';
  projection_version: 'ztf-cutout-wcs-display-v1';
  coordinate_owner: 'python_astropy_wcs' | 'javascript_tan_wcs';
  epochs: SsoDisplayEpoch[];
  limitation_codes: string[];
}

export interface LiveProgressProjection {
  phase: LivePhase;
  detail?: string;
}

export interface LiveReportProjection {
  result: LiveNodeResult | null;
  ssoDisplayOverlay?: SsoDisplayOverlay;
}
