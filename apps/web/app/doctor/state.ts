import type { Diagnosis } from "@/lib/doctor";

export interface DoctorState {
  url: string;
  result: Diagnosis | null;
  error: string | null;
}

export const initialDoctorState: DoctorState = { url: "", result: null, error: null };
