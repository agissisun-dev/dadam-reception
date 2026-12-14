export type TaskStatus = "todo" | "done";

export type Task = {
  id: number;
  title: string;
  due_date: string; // YYYY-MM-DD
  guide_text: string;
  status: TaskStatus;
  completed_at: string | null;
  completed_by: string | null;
  completion_memo: string | null;
  created_at: string;
};

export type TaskInput = {
  title: string;
  due_date: string;
  guide_text: string;
};

export type Condition = "digestive" | "skin" | "general";

/** 내원 경로 (V9). 옛 환자는 null */
export type PatientSource = "youtube" | "blog" | "naver" | "instagram" | "referral" | "signboard" | "other";

export type Patient = {
  id: number;
  name: string;
  phone: string;
  family_phone: string | null;
  family_note: string | null;
  condition: Condition;
  memo: string | null;
  source: PatientSource | null;
  source_note: string | null; // 어떤 영상·글·누구 소개인지 대략
  excluded_at: string | null;
  excluded_reason: string | null;
  weekly_status: WeeklyStatus;
  weekly_weekday: number;
  weekly_interval: number;
  weekly_round: number;
  weekly_next_date: string | null;
  weekly_started_at: string | null;
  created_at: string;
};

export type Prescription = {
  id: number;
  patient_id: number;
  receive_date: string;
  days: number;
  packs: number | null;
  per_day: number | null;
  memo: string | null;
  status: "active" | "closed";
  created_at: string;
};

export type HappyCall = {
  id: number;
  prescription_id: number;
  round: 1 | 2;
  due_date: string;
  auto_due_date: string;
  note: string;
  status: "pending" | "contacted" | "closed";
  missed_count: number;
  created_at: string;
};

export type ContactAction = "contacted" | "missed" | "represcribed" | "excluded" | "rescheduled";
export type ContactChannel = "phone" | "kakao" | "sms";

export type ContactLog = {
  id: number;
  happy_call_id: number;
  action: ContactAction;
  channel: ContactChannel | null;
  memo: string | null;
  staff_name: string;
  created_at: string;
};

/** 명단 한 줄: 해피콜 + 처방 + 환자, 그리고 이 환자의 몇 번째 처방인지 */
export type HappyCallRow = HappyCall & {
  prescription: Prescription & { patient: Patient };
  prescription_seq: number;
};

export type PatientInput = {
  name: string;
  phone: string;
  family_phone: string;
  family_note: string;
  condition: Condition;
  memo: string;
  source: PatientSource | "";
  source_note: string;
};

export type PrescriptionInput = {
  receive_date: string;
  days: number;
  packs: number | null;
  per_day: number | null;
  memo: string;
};

export type TemplateKind = "task" | "weekly";

export type Template = {
  id: number;
  kind: TemplateKind;
  name: string;
  title: string | null;
  body: string;
  date_rule: string | null;
  condition: Condition | null;
  round: number | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
};

export type TemplateInput = Omit<Template, "id" | "created_at" | "updated_at">;

export type WeeklyStatus = "off" | "active" | "dormant";
export type WeeklyAction = "sent" | "skipped_visited" | "no_reply" | "dormant" | "excluded";
export type ReplyStatus = "none" | "waiting_doctor" | "reviewed";

export type WeeklyContact = {
  id: number;
  patient_id: number;
  round: number;
  planned_date: string;
  action: WeeklyAction;
  message: string | null;
  patient_reply: string | null;
  reply_status: ReplyStatus;
  doctor_note: string | null;
  staff_name: string;
  created_at: string;
};

/** 주간 관리 명단 한 줄 */
export type WeeklyRow = Patient & {
  last: WeeklyContact | null;
  lastReviewed: WeeklyContact | null;
  noReplyStreak: number;
};

/** 문자 발송 장부 한 줄. 서버가 성공·실패 모두 남긴다. */
export type SmsLog = {
  id: number;
  patient_id: number | null;
  patient_name: string;
  recipient_label: string;
  to_phone: string;
  text: string;
  sms_type: "SMS" | "LMS";
  staff_name: string;
  ok: boolean;
  error: string | null;
  message_id: string | null;
  created_at: string;
};

/** 약장 품목. 약(medicine)·외용제(topical)·용품(supply: 핫팩·한방파스 등). */
/** 재고 5칸(V15): 다담환약 · 외용제 · 용품 · 보험약(엑스제, 병원별·포) · 약침 */
export type CabinetKind = "medicine" | "topical" | "supply" | "insured" | "yakchim" | "treatment" | "brewroom";
export type CabinetItem = {
  id: number;
  name: string;
  kind: CabinetKind;
  min_stock: number;
  active: boolean;
  sort_order: number;
  /** null = 두 병원 공통. 보험약은 병원별(V15) */
  clinic: "S" | "N" | null;
  /** 개 · 포(보험약) · 병(약침) 등 */
  unit: string;
  created_at: string;
};
export type CabinetItemInput = Omit<CabinetItem, "id" | "created_at">;

/** 약장 장부 한 줄. 넣기만 가능, 앱에서 수정·삭제 불가. */
export type CabinetMoveKind = "in" | "out" | "count" | "discard";
/** 나감 사유: 판매 · 리뷰 증정 · 서비스 · 기타 */
export type CabinetPurpose = "sale" | "review" | "service" | "other";
export type CabinetMove = {
  id: number;
  item_id: number;
  kind: CabinetMoveKind;
  qty: number;
  expiry: string | null;
  purpose: CabinetPurpose | null;
  patient_id: number | null;
  patient_name: string | null;
  staff_name: string;
  memo: string | null;
  diff: number | null;
  created_at: string;
};

/** 처리가 끝난 해피콜 + 마지막 처리 기록(달력 완료 표시용). prescription_seq는 여기선 안 쓴다(0). */
export type HandledHappyCall = HappyCallRow & { last: ContactLog | null };

/** 주간 관리 기록 + 환자 이름(달력 완료 표시용) */
export type WeeklyContactWithName = WeeklyContact & { patient: { name: string } | null };

/** 수납 장부 (V4). 약어 묶음: 탕약·약장 품목·치료·엑스제·기타 */
export type LedgerGroup = "decoction" | "cabinet" | "treatment" | "extract" | "other";
export type DecoctionKind = "insurance" | "general" | "fermented";
export type LedgerCode = {
  id: number;
  code: string;
  name: string;
  group: LedgerGroup;
  cabinet_item_id: number | null;
  decoction_kind: DecoctionKind | null;
  /** 엑스제: 하루 포 수(없으면 3). "오적산2일" → 2 × per_day 포 나감 (V15) */
  per_day: number | null;
  active: boolean;
  sort_order: number;
  created_at: string;
};
export type LedgerCodeInput = Omit<LedgerCode, "id" | "created_at">;
export type LedgerDay = { day: string; closed_at: string | null; closed_by: string | null; memo: string | null };
/** 장부 금액 칸 이름 (붉은 칸 표시용) */
export type RedField = "cash" | "cash_receipt" | "card";
export type LedgerEntry = {
  id: number;
  day: string;
  seq: number;
  patient_id: number | null;
  patient_name: string;
  insurance_kind: string | null;
  cash: number;
  cash_receipt: number;
  card: number;
  note_raw: string;
  memo: string | null;
  staff_name: string;
  /** normal · correction(마감 뒤 정정) · refund(환불, V18: 돌려준 날 장부에 마이너스) */
  kind: "normal" | "correction" | "refund";
  corrects_id: number | null;
  correction_reason: string | null;
  packs_missing: boolean;
  /** 붉은 금액 표시: 제로페이·서울페이·계좌입금처럼 접수실 서랍에 돈이 없는 줄. 금액은 합계에 그대로 들어간다(2026-11-05) */
  off_total: boolean;
  pay_note: string | null;
  /** 붉게 표시한 칸(V16, 2026-11-16). V16 SQL 전 표에는 없어서 undefined → off_total로 판단 */
  red_fields?: RedField[] | null;
  created_at: string;
  updated_at: string;
};
export type LedgerItem = {
  id: number;
  entry_id: number;
  code: string;
  name: string;
  group: LedgerGroup;
  qty: number;
  amount: number | null;
  days: number | null;
  split: number | null;
  raw: string;
  prescription_id: number | null;
  cabinet_move_id: number | null;
  created_at: string;
};
/** 줄 + 항목 + (처방이 있으면) 해피콜 날짜 */
export type LedgerEntryWithItems = LedgerEntry & {
  items: LedgerItem[];
  prescriptions: { id: number; happy_calls: { round: number; due_date: string; status: string }[] }[];
};
export type LedgerExpense = { id: number; day: string; title: string; amount: number; staff_name: string; created_at: string };

/** 약대장 (V5). 한 칸 = 탕전 일정 하나 */
export type BrewKind = "decoction" | "ferment_start" | "ferment_end" | "batch" | "note";
export type BrewJob = {
  id: number;
  day: string | null; // 달이는 날, null = 날짜 미정
  slot: "am" | "pm";
  kind: BrewKind;
  patient_id: number | null;
  patient_name: string;
  title: string;
  delivery: "pickup" | "courier" | null;
  region: string | null;
  pouch: string | null;
  split_no: number | null;
  split_of: number | null;
  memo: string | null;
  max_jobs: number | null;
  status: "planned" | "done";
  done_at: string | null;
  done_by: string | null;
  receive_day: string | null;
  prescription_id: number | null;
  ledger_entry_id: number | null;
  pair_id: number | null;
  /** 발효탕약 3일 / 발효환 5일. 기존 기록은 3일로 취급 */
  fermentation_days?: 3 | 5 | null;
  sort_order: number;
  staff_name: string;
  /** 어느 병원 약인지 (S 다담에스 · N 노원다담). 약대장은 두 병원이 같이 보고 색으로 구분한다. 넣을 때는 비워 두면 로그인한 병원. */
  clinic?: "S" | "N";
  created_at: string;
  updated_at: string;
};
export type BrewWeekdayRule = { weekday: number; note: string; max_jobs: number };

/** 예약차트 (V7) */
export type AppointmentKind = "consult" | "treatment";
export type Appointment = {
  id: number;
  clinic: "S" | "N";
  day: string;
  time: string; // HH:MM
  kind: AppointmentKind;
  patient_id: number | null;
  patient_name: string;
  phone: string | null;
  /** Set only when this booking explicitly selected a linked patient or entered its own valid phone. */
  sms_recipient_verified?: boolean;
  source: "desk" | "naver" | "happycall" | "ledger";
  status: "booked" | "arrived" | "noshow" | "cancelled";
  memo: string | null;
  naver_key: string | null;
  happy_call_id: number | null;
  ledger_entry_id: number | null;
  notified_at: string | null;
  notify_note: string | null;
  remind_sent_at: string | null; // 전날 리마인더 보낸 시각 (V8)
  remind_note: string | null;
  staff_name: string;
  created_at: string;
  updated_at: string;
};
export type ClinicDayOverride = {
  clinic: "S" | "N";
  day: string;
  open: boolean;
  start_time: string | null;
  end_time: string | null;
  lunch_start: string | null;
  lunch_end: string | null;
  memo: string | null;
};
export type AppointmentSettings = {
  clinic: "S" | "N";
  slot_minutes: number;
  consult_per_slot: number;
  treatment_per_slot: number;
  notify_body: string;
  auto_notify: boolean; // 잡히는 순간 확인 문자 (V8)
  remind_enabled: boolean; // 전날 17시 리마인더 (V8)
  remind_body: string;
};

/** 재진콜(다시 연락, V12). 한약 드신 분께 경과를 묻는 연락 한 묶음. */
export type RecontactSegment = "due_now" | "due_soon" | "vip" | "once_p1" | "once_p2" | "lapsed" | "tonic";
export type RecontactStatus = "todo" | "sent" | "replied" | "booked" | "declined" | "rest";
export type Recontact = {
  id: number;
  clinic: "S" | "N";
  patient_id: number | null;
  patient_name: string;
  birth_hint: string | null;
  segment: RecontactSegment;
  call_target: boolean;
  herb_count: number | null;
  last_herb_date: string | null;
  avg_interval_days: number | null;
  herb_kind: string | null;
  doctor_note: string | null;
  draft_text: string | null;
  variant: "A" | "B";
  status: RecontactStatus;
  sent_at: string | null;
  sent_by: string | null;
  sent_text: string | null;
  reply_text: string | null;
  replied_at: string | null;
  doctor_reply: string | null;
  called_at: string | null;
  call_result: string | null;
  attempts: number;
  memo: string | null;
  staff_name: string;
  created_at: string;
  updated_at: string;
};
/** 명단 한 줄 + 연결된 환자의 연락처 */
export type RecontactRow = Recontact & { patient: { id: number; clinic: "S" | "N"; name: string; phone: string; excluded_at: string | null } | null };
export type RecontactSettings = {
  clinic: "S" | "N";
  daily_cap: number;
  body_a: string;
  body_b: string;
  /** 오래 못 뵌 단골(VIP·오래됨·공진단)께 드리는 첫 문자 */
  body_vip: string;
  /** 한 번 드신 분께 드리는 첫 문자 */
  body_once: string;
  body_reply: string;
  body_missed: string;
};

/** 물품 신청함 (V14, 2026-11-13) */
export type SupplyCategory = "yakchim" | "treatment" | "office";
export type SupplyStatus = "requested" | "approved" | "ordered" | "received" | "cancelled";
export type SupplyRequest = {
  id: number;
  clinic: "S" | "N";
  text: string;
  category: SupplyCategory;
  status: SupplyStatus;
  requested_by: string;
  requested_at: string;
  price: number | null;
  vendor: string | null;
  price_note: string | null;
  product_url: string | null;
  priced_at: string | null;
  approved_at: string | null;
  ordered_at: string | null;
  received_at: string | null;
  received_by: string | null;
  cancelled_at: string | null;
  memo: string | null;
  created_at: string;
};

/** 완료 해피콜에 덧붙이는 별도 기록. 원래 처리 기록은 바꾸지 않음. */
export type HappyCallAddendum = {
  id: number;
  happy_call_id: number;
  memo: string;
  staff_name: string;
  created_at: string;
};
