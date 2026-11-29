// Response shapes of /udhaar (see apps/api/src/modules/udhaar). Money arrives as strings.
import type { AgeingBucket, UdhaarSide } from '@boltabiz/shared';

export type { AgeingBucket, UdhaarSide };

export type BillStatus = 'UNPAID' | 'PARTLY_PAID' | 'SETTLED';

export type Allocation = {
  id: string;
  paymentId: string;
  billId: string;
  amount: string;
  paymentVoucherNo: number;
  paymentDate: string;
  billVoucherNo: number;
  active: boolean;
};

export type Bill = {
  id: string;
  partyId: string;
  type: 'SALE' | 'PURCHASE' | 'OPENING_BALANCE';
  side: UdhaarSide;
  voucherNo: number;
  occurredAt: string;
  billDate: string;
  dueDate: string | null;
  paymentTermDays: number | null;
  totalAmount: string;
  credit: string;
  allocated: string;
  outstanding: string;
  status: BillStatus;
  bucket: AgeingBucket | null;
  daysOverdue: number | null;
  partyName?: string;
  partyPhone?: string | null;
  allocations?: Allocation[];
};

export type OpenPayment = {
  id: string;
  partyId: string;
  type: 'PAYMENT_IN' | 'PAYMENT_OUT';
  side: UdhaarSide;
  voucherNo: number;
  occurredAt: string;
  date: string;
  amount: string;
  allocated: string;
  unallocated: string;
  allocations?: Allocation[];
  suggested?: { billId: string; amount: string }[];
};

export type AgeingRow = { bucket: AgeingBucket; amount: string; bills: number };

export type SideOverview = {
  total: string;
  billsOutstanding: string;
  onAccount: string;
  overdue: string;
  overdueParties: number;
  dueSoon: string;
  dueSoonParties: number;
  parties: number;
  ageing: AgeingRow[];
};

export type Overview = {
  today: string;
  timezone: string;
  dueSoonDays: number;
  receivable: SideOverview;
  payable: SideOverview;
  upcomingSupplierBills: Bill[];
};

export type PartySide = {
  side: UdhaarSide;
  outstanding: string;
  billsOutstanding: string;
  onAccount: string;
  overdue: string;
  dueSoon: string;
  openBills: number;
  overdueBills: number;
  noDueDateBills: number;
  nextDueDate: string | null;
  oldestDueDate: string | null;
  oldestUnpaidBillDate: string | null;
  maxDaysOverdue: number;
  lastPaymentDate: string | null;
};

export type PartyRow = PartySide & {
  partyId: string;
  name: string;
  phone: string | null;
  type: 'CUSTOMER' | 'SUPPLIER' | 'BOTH';
  buckets: AgeingBucket[];
};

export type PartyList = {
  today: string;
  side: UdhaarSide;
  total: number;
  page: number;
  limit: number;
  parties: PartyRow[];
};

export type PartyDetail = {
  today: string;
  party: {
    id: string;
    name: string;
    phone: string | null;
    type: 'CUSTOMER' | 'SUPPLIER' | 'BOTH';
    balance: string;
    paymentTermDays: number | null;
  };
  sides: PartySide[];
  bills: Bill[];
  payments: OpenPayment[];
};

export type DueDateChange = {
  id: string;
  oldDueDate: string | null;
  newDueDate: string | null;
  reason: string | null;
  changedBy: string;
  changedAt: string;
};
