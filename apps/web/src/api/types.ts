// Response shapes of the BoltaBiz API (see apps/api DTOs). Decimals arrive as strings.
import type {
  AiExtraction,
  ClarificationField,
  ClarificationReason,
  PostTransactionInput,
} from '@boltabiz/shared';

export type Role = 'OWNER' | 'STAFF';
export type TxnType =
  | 'SALE'
  | 'PURCHASE'
  | 'PAYMENT_IN'
  | 'PAYMENT_OUT'
  | 'STOCK_TRANSFER'
  | 'OPENING_STOCK'
  | 'OPENING_BALANCE'
  | 'STOCK_ADJUSTMENT';
export type PaymentMode = 'CASH' | 'UPI' | 'BANK';
export type BalanceDirection = 'RECEIVABLE' | 'PAYABLE' | 'SETTLED';

export type Session = {
  user: { id: string; name: string; phone: string };
  business: { id: string; name: string };
  role: Role;
};

export type DemoAccount = {
  phone: string;
  name: string;
  role: Role;
  businessId: string;
  businessName: string;
};

export type Ref = { id: string; name: string };
export type GodownRef = { id: string; code: string; name: string };

export type Godown = GodownRef & { nameHi: string | null; isActive: boolean };
export type Unit = { id: string; code: string; name: string; nameHi: string | null };
export type Item = {
  id: string;
  name: string;
  nameHi: string | null;
  isActive: boolean;
  baseUnitId: string;
  units: { unitId: string; code: string; factor: string; isBase: boolean }[];
};
export type Party = {
  id: string;
  name: string;
  type: 'CUSTOMER' | 'SUPPLIER' | 'BOTH';
  phone: string | null;
  balance: string;
  balanceDirection: BalanceDirection;
};

export type PreviewWarning = {
  code: 'INSUFFICIENT_STOCK';
  message: string;
  godownId: string;
  itemId: string;
  available: string;
  required: string;
};

export type Preview = {
  canPost: boolean;
  requiresOverride: boolean;
  input: PostTransactionInput;
  confirm: {
    previewToken: string;
    expiresInSeconds: number;
    transaction: PostTransactionInput;
  } | null;
  transaction: {
    type: TxnType;
    party:
      | (Ref & { balanceBefore: string; balanceAfter: string; directionAfter: BalanceDirection })
      | null;
    lines: {
      lineNo: number;
      item: { id: string; name: string; nameHi: string | null } | null;
      godown: GodownRef | null;
      toGodown: GodownRef | null;
      unit: { id: string; code: string } | null;
      quantity: string;
      quantityBase: string;
      rate: string | null;
      rateUnit: { id: string; code: string } | null;
      amount: string;
    }[];
    totalAmount: string;
    paidAmount: string;
    creditAmount: string;
    paymentMode: PaymentMode | null;
  };
  stockEffects: {
    godown: GodownRef | null;
    item: Ref | null;
    baseUnit: string | null;
    before: string;
    change: string;
    after: string;
  }[];
  ledgerEffects: { type: string; amount: string }[];
  warnings: PreviewWarning[];
};

export type Clarification = {
  field: ClarificationField;
  reason: ClarificationReason;
  lineIndex?: number;
  mention?: string | null;
  message: string;
  options: { id: string; label: string }[];
};

export type ResolutionWarning = {
  code: string;
  message: string;
  lineIndex?: number;
  params?: Record<string, string>;
};

export type StockCountLine = {
  item: { id: string; name: string; nameHi: string | null };
  godown: GodownRef;
  unitId: string;
  unit: string;
  baseUnit: string;
  counted: string;
  countedBase: string;
  recordedBase: string;
  recordedInUnit: string;
  varianceBase: string;
  varianceInUnit: string;
  status: 'MATCH' | 'SHORT' | 'EXCESS';
};

export type VoiceResult = {
  text: string;
  intent: AiExtraction['intent'];
  extraction: AiExtraction;
  aiNotes: string[];
  status: 'READY' | 'NEEDS_CLARIFICATION' | 'UNSUPPORTED' | 'STOCK_COUNT';
  transactionType?: TxnType;
  message?: string;
  clarifications: Clarification[];
  warnings: ResolutionWarning[];
  preview?: Preview;
  stockCount?: StockCountLine[];
};

export type TransactionSummary = {
  id: string;
  voucherNo: number;
  type: TxnType;
  status: 'POSTED' | 'VOID';
  occurredAt: string;
  party: Ref | null;
  totalAmount: string;
  paidAmount: string;
  creditAmount: string;
  paymentMode: PaymentMode | null;
  items?: { item: Ref; quantity: string; unit: string }[];
};

export type StockRow = {
  item: { id: string; name: string; nameHi: string | null; isActive: boolean };
  baseUnit: string;
  totalBase: string;
  totalInUnits: { unit: string; quantity: string }[];
  godowns: {
    godown: GodownRef;
    quantityBase: string;
    inUnits: { unit: string; quantity: string }[];
    isNegative: boolean;
  }[];
};

export type Dashboard = {
  date: string;
  sales: { count: number; total: string; receivedAtSale: string; onCredit: string };
  purchases: { count: number; total: string; paidAtPurchase: string; onCredit: string };
  moneyIn: { total: string; byMode: Record<PaymentMode, string> };
  moneyOut: { total: string; byMode: Record<PaymentMode, string> };
  outstanding: {
    totalReceivable: string;
    receivableParties: number;
    totalPayable: string;
    payableParties: number;
  };
  stock: {
    godowns: {
      godown: GodownRef;
      itemsInStock: number;
      totals: { unit: string; quantity: string }[];
    }[];
    negativeStock: { godown: string; item: string; quantityBase: string; baseUnit: string }[];
  };
  recentTransactions: TransactionSummary[];
};

export type Outstanding = { totalReceivable: string; totalPayable: string; parties: Party[] };

export type LedgerStatement = {
  party: Party;
  entries: {
    id: string;
    type: string;
    occurredAt: string;
    amount: string;
    balanceAfter: string;
    transaction: { id: string; voucherNo: number; type: TxnType; status: string };
  }[];
};

// ───────────── Stock audit ─────────────

export type UnitQuantity = { unitId: string; unit: string; quantity: string };
export type QtyView = { base: string; inUnits: UnitQuantity[] };
export type AuditStatus = 'DRAFT' | 'APPROVED' | 'CANCELLED';
export type CountStatus = 'MATCH' | 'SHORT' | 'EXCESS';

export type AuditSummary = {
  id: string;
  status: AuditStatus;
  godown: GodownRef;
  createdBy: Ref;
  createdAt: string;
  approvedAt: string | null;
  counted: number;
  differences: number;
};

export type AuditLine = {
  id: string;
  item: { id: string; name: string; nameHi: string | null };
  baseUnit: string;
  counted: QtyView & { quantity: string; unit: { id: string; code: string } };
  expectedAtCount: QtyView;
  variance: QtyView;
  status: CountStatus;
  source: 'MANUAL' | 'VOICE';
  voiceText: string | null;
  countedBy: Ref;
  countedAt: string;
  currentBalance: QtyView;
  projectedAfter: QtyView;
  reason: string | null;
  balanceBefore: QtyView | null;
  balanceAfter: QtyView | null;
};

export type AuditView = {
  id: string;
  status: AuditStatus;
  godown: GodownRef & { nameHi: string | null };
  notes: string | null;
  createdBy: Ref;
  createdAt: string;
  approvedBy: Ref | null;
  approvedAt: string | null;
  cancelledBy: Ref | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  adjustmentTransaction: { id: string; voucherNo: number } | null;
  previousAuditAt: string | null;
  summary: { counted: number; matched: number; short: number; excess: number };
  lines: AuditLine[];
};

export type Movement = {
  id: string;
  type: string;
  occurredAt: string;
  baseUnit: string;
  quantityBase: string;
  transaction: { id: string; voucherNo: number; type: TxnType; status: string; party: Ref | null };
};
