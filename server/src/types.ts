export interface ProfileData {
  name?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  location?: string;
  linkedin?: string;
  github?: string;
  website?: string;
  workAuthorization?: string;
  needsSponsorship?: boolean;
  targetTitles?: string[];
  locations?: string[];
  remoteOk?: boolean;
  minSalary?: number;
  dealbreakers?: string[];
  tone?: string;
}

export interface Profile {
  data: ProfileData;
  resume_md: string;
}

export interface JobInput {
  source: string;
  external_id: string;
  company: string;
  title: string;
  location?: string;
  url?: string;
  description: string;
  salary?: string;
  posted_at?: string | null;
}

export interface FitResult {
  score: number;
  summary: string;
  matches: string[];
  gaps: string[];
  dealbreaker: boolean;
}
