import { Injectable, signal, computed, effect, inject } from '@angular/core';
import {
  Person,
  CategoryGroup,
  CategoryItem,
  Transaction,
  MonthlyBudget,
  BankConfig,
  AppDataBackup,
  SplitType,
  SplitMode,
  CategoryRule,
  ExcludeRule,
  ImportDraft,
  EveryDollarPeriodCurrencyRule,
  StatementBatchSnapshot
} from '../models';
import { DEFAULT_PERSONS, DEFAULT_BANKS, DEFAULT_CATEGORY_GROUPS, DEFAULT_RULES } from '../constants/default-data';
import { StorageService } from './storage.service';
import { matchesRuleKeyword, splitRuleKeywords } from '../utils/rule-matcher';

declare const google: any;

export interface Toast {
  id: string;
  message: string;
  type: 'success' | 'error' | 'info';
}

export interface ConfirmModalConfig {
  title: string;
  message: string;
  resolve: (value: boolean) => void;
}

export interface AlertModalConfig {
  title: string;
  message: string;
  resolve: () => void;
}

export interface SettlementSummary {
  personAPaid: number;
  personBPaid: number;
  personAShare: number;
  personBShare: number;
  personAOwesPersonB: number;
  personBOwesPersonA: number;
  netOwedAmount: number;
  debtorName: string;
  creditorName: string;
  isSettled: boolean;
  carryoverAmount: number;
  carryoverDebtor: string;
  carryoverCreditor: string;
  thisMonthNetOwed: number;
  thisMonthDebtor: string;
  thisMonthCreditor: string;
  itemizedDetails: {
    id: string;
    date: string;
    description: string;
    paidBy: string;
    amount: number;
    splitType: SplitType;
    personAShare: number;
    personBShare: number;
    category?: string;
  }[];
}

export interface ImportedBatch {
  fileName: string;
  count: number;
  minDate: string;
  maxDate: string;
  totalAmount: number;
  owner: string;
  bank: string;
  reviewCount: number;
  reimbursableCount: number;
  doneCount: number;
}

export interface BankBatchesGroup {
  bank: string;
  count: number;
  totalAmount: number;
  reviewCount: number;
  latestDate: string;
  batches: ImportedBatch[];
}

export interface OwnerBatchesGroup {
  owner: string;
  count: number;
  totalAmount: number;
  reviewCount: number;
  latestDate: string;
  batches: ImportedBatch[];
  bankGroups: BankBatchesGroup[];
}

export interface StatementPeriodGroup {
  period: 'recent' | 'earlier';
  label: string;
  icon: string;
  count: number;
  totalAmount: number;
  ownerGroups: OwnerBatchesGroup[];
}

export interface RuleDiffChange {
  field: 'category' | 'split' | 'paidBy' | 'note' | 'incomeMonth';
  label: string;
  from: string;
  to: string;
}

export type RuleCategoryScope = 'SAME' | 'SAME_AND_UNCAT' | 'ALL';

export interface RuleTxDiffItem {
  tx: Transaction;
  changes: RuleDiffChange[];
  categoryStatus?: 'SAME' | 'UNCATEGORIZED' | 'DIFFERENT';
  isSameCategory?: boolean;
  isUncategorized?: boolean;
  isDifferentCategory?: boolean;
}

export interface RuleConfirmModalData {
  title?: string;
  rule: CategoryRule;
  oldRule?: CategoryRule | null;
  affectedCount?: number;
  diffs: RuleTxDiffItem[];
  allDiffs?: RuleTxDiffItem[];
  categoryScope?: RuleCategoryScope;
  source?: 'ledger' | 'import' | 'all';
  onConfirm: (selectedDiffs?: RuleTxDiffItem[]) => void;
  onCancel?: () => void;
  onSaveRuleOnly?: () => void;
  onSaveOnly?: () => void;
}

export const DEFAULT_EXCLUDE_RULES: ExcludeRule[] = [];

@Injectable({
  providedIn: 'root'
})
export class TransactionService {
  private readonly GOOGLE_CLIENT_ID = '905187123985-efr820m362ghf1u5i6j10s8l4vff9o42.apps.googleusercontent.com';

  // Core State Signals
  public persons = signal<Person[]>(DEFAULT_PERSONS);
  public categoryGroups = signal<CategoryGroup[]>(DEFAULT_CATEGORY_GROUPS);
  public transactions = signal<Transaction[]>([]);
  public monthlyBudgets = signal<MonthlyBudget[]>([]);
  public bankConfigs = signal<BankConfig[]>(DEFAULT_BANKS);
  public rules = signal<CategoryRule[]>(DEFAULT_RULES);
  public excludeRules = signal<ExcludeRule[]>(DEFAULT_EXCLUDE_RULES);
  public deletedSignatures = signal<string[]>([]);
  public deletedTransactions = signal<Transaction[]>([]);
  public excludedSignatures = signal<string[]>([]);
  public excludedTransactions = signal<Transaction[]>([]);
  public statementSnapshots = signal<StatementBatchSnapshot[]>([]);
  public batchToEdit = signal<string | null>(null);
  public activeTab = signal<'dashboard' | 'ledger' | 'import' | 'settings'>('dashboard');

  public saveStatementSnapshot(snapshot: StatementBatchSnapshot): void {
    if (!snapshot || !snapshot.fileName) return;
    this.statementSnapshots.update((list) => {
      const idx = list.findIndex((s) => s.fileName === snapshot.fileName);
      if (idx >= 0) {
        const next = [...list];
        next[idx] = snapshot;
        return next;
      }
      return [...list, snapshot];
    });
  }

  public deleteStatementSnapshot(fileName: string): void {
    if (!fileName) return;
    this.statementSnapshots.update((list) => list.filter((s) => s.fileName !== fileName));
  }

  public getStatementSnapshot(fileName: string): StatementBatchSnapshot | undefined {
    return this.statementSnapshots().find((s) => s.fileName === fileName);
  }

  // Statement Import Draft Signal
  private readonly DRAFT_STORAGE_KEY = 'splitboard_import_draft';
  public importDraft = signal<ImportDraft | null>(this.loadImportDraft());

  public switchTab(tab: 'dashboard' | 'ledger' | 'import' | 'settings'): void {
    this.activeTab.set(tab);
  }

  public requestEditBatch(fileName: string): void {
    if (!fileName) return;
    this.batchToEdit.set(fileName);
    if (this.activeTab() !== 'ledger') {
      this.switchTab('ledger');
    }
  }

  // Settings Signals
  public theme = signal<'dark' | 'light'>('dark');
  public dateFormat = signal<string>('dd/MM/yyyy');
  public fullDateFormat = signal<string>('MMMM d, yyyy');
  public numericDateFormat = signal<string>('dd/MM/yyyy');
  public currency = signal<string>('EUR');
  public numberFormat = signal<string>('1,234.56');
  public autoSyncGoogleDrive = signal<boolean>(false);
  public googleFileName = signal<string>('splitboard_backup.json');
  public googleClientId = signal<string>('309949315167-dfr5pfvogun0lq4lohg9v79g4cp3uvss.apps.googleusercontent.com');

  // Currency & Multi-Currency State
  public visibleCurrencies = signal<string[]>(['EUR', 'USD', 'INR', 'GBP']);
  public exchangeRates = signal<Record<string, number>>({
    'EUR_USD': 1.085,
    'USD_EUR': 0.9216,
    'EUR_INR': 90.5,
    'INR_EUR': 0.01105,
    'EUR_GBP': 0.855,
    'GBP_EUR': 1.1696,
    'USD_INR': 83.4,
    'INR_USD': 0.01199,
    'GBP_USD': 1.27,
    'USD_GBP': 0.7874,
    'GBP_INR': 105.8,
    'INR_GBP': 0.00945
  });
  public lastRatesRefresh = signal<number | null>(null);
  public isFetchingRates = signal<boolean>(false);

  // EveryDollar Period Currency Rules & Historical Rates
  public edCurrencyRules = signal<EveryDollarPeriodCurrencyRule[]>([]);
  public edDefaultCurrency = signal<string>('USD');
  public edIncludeInSplit = signal<boolean>(false);
  public yearlyExchangeRates = signal<Record<string, number>>({});
  private readonly ED_RULES_STORAGE_KEY = 'splitboard_ed_currency_rules';
  private readonly ED_DEF_CURR_STORAGE_KEY = 'splitboard_ed_default_currency';
  private readonly YEARLY_RATES_STORAGE_KEY = 'splitboard_yearly_exchange_rates';
  private readonly ED_INCLUDE_IN_SPLIT_KEY = 'splitboard_ed_include_in_split';

  // UI State Signals
  public toasts = signal<Toast[]>([]);
  public confirmModal = signal<ConfirmModalConfig | null>(null);
  public alertModal = signal<AlertModalConfig | null>(null);
  public ruleConfirmModal = signal<RuleConfirmModalData | null>(null);
  public ruleModalCategoryScope = signal<RuleCategoryScope>('SAME');
  public ruleModalSelectedIds = signal<Set<string>>(new Set());

  public getFilteredRuleDiffs(diffs: RuleTxDiffItem[], scope: RuleCategoryScope): RuleTxDiffItem[] {
    if (!diffs) return [];
    if (scope === 'ALL') return diffs;
    if (scope === 'SAME') return diffs.filter((d) => d.isSameCategory);
    if (scope === 'SAME_AND_UNCAT') return diffs.filter((d) => d.isSameCategory || d.isUncategorized);
    return diffs;
  }

  public activeRuleModalDiffs = computed(() => {
    const modal = this.ruleConfirmModal();
    if (!modal) return [];
    const diffs = modal.allDiffs || modal.diffs;
    const scope = this.ruleModalCategoryScope();
    return this.getFilteredRuleDiffs(diffs, scope);
  });

  public ruleModalCounts = computed(() => {
    const modal = this.ruleConfirmModal();
    if (!modal) return { total: 0, same: 0, uncat: 0, different: 0, selected: 0 };
    const all = modal.allDiffs || modal.diffs;
    const same = all.filter((d) => d.isSameCategory).length;
    const uncat = all.filter((d) => d.isUncategorized).length;
    const different = all.filter((d) => d.isDifferentCategory).length;
    const selected = this.ruleModalSelectedIds().size;
    return { total: all.length, same, uncat, different, selected };
  });

  public openRuleConfirmModal(data: RuleConfirmModalData): void {
    const all = data.diffs || [];
    const sameCount = all.filter((d) => d.isSameCategory).length;
    // Default to 'SAME' if there are transactions in the same category; otherwise if uncat exist, 'SAME_AND_UNCAT'; otherwise 'ALL'
    let defaultScope: RuleCategoryScope = 'SAME';
    if (sameCount === 0) {
      const uncatCount = all.filter((d) => d.isUncategorized).length;
      defaultScope = uncatCount > 0 ? 'SAME_AND_UNCAT' : 'ALL';
    }
    const initialScope = data.categoryScope || defaultScope;
    this.ruleModalCategoryScope.set(initialScope);

    const visible = this.getFilteredRuleDiffs(all, initialScope);
    const initialSelected = new Set<string>(visible.map((d) => d.tx.id));
    this.ruleModalSelectedIds.set(initialSelected);

    this.ruleConfirmModal.set({
      ...data,
      allDiffs: all,
      diffs: visible,
      affectedCount: initialSelected.size
    });
  }

  public setRuleModalCategoryScope(scope: RuleCategoryScope): void {
    this.ruleModalCategoryScope.set(scope);
    const modal = this.ruleConfirmModal();
    if (!modal) return;
    const all = modal.allDiffs || modal.diffs;
    const visible = this.getFilteredRuleDiffs(all, scope);
    this.ruleModalSelectedIds.set(new Set(visible.map((d) => d.tx.id)));
  }

  public toggleRuleModalTx(id: string): void {
    this.ruleModalSelectedIds.update((set) => {
      const next = new Set(set);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  public isRuleModalTxSelected(id: string): boolean {
    return this.ruleModalSelectedIds().has(id);
  }

  public toggleSelectAllRuleModal(): void {
    const visible = this.activeRuleModalDiffs();
    const currentSelected = this.ruleModalSelectedIds();
    const allSelected = visible.length > 0 && visible.every((d) => currentSelected.has(d.tx.id));
    if (allSelected) {
      this.ruleModalSelectedIds.set(new Set());
    } else {
      this.ruleModalSelectedIds.set(new Set(visible.map((d) => d.tx.id)));
    }
  }

  public selectAllRuleModal(): void {
    const visible = this.activeRuleModalDiffs();
    this.ruleModalSelectedIds.set(new Set(visible.map((d) => d.tx.id)));
  }

  public deselectAllRuleModal(): void {
    this.ruleModalSelectedIds.set(new Set());
  }

  public confirmRuleModal(): void {
    const modal = this.ruleConfirmModal();
    if (!modal) return;
    const selectedIds = this.ruleModalSelectedIds();
    const all = modal.allDiffs || modal.diffs;
    const selectedDiffs = all.filter((d) => selectedIds.has(d.tx.id));
    this.ruleConfirmModal.set(null);
    modal.onConfirm(selectedDiffs);
  }

  public saveRuleOnlyModal(): void {
    const modal = this.ruleConfirmModal();
    if (!modal) return;
    this.ruleConfirmModal.set(null);
    if (modal.onSaveRuleOnly) modal.onSaveRuleOnly();
    else if (modal.onSaveOnly) modal.onSaveOnly();
  }

  public cancelRuleModal(): void {
    const modal = this.ruleConfirmModal();
    if (!modal) return;
    this.ruleConfirmModal.set(null);
    if (modal.onCancel) modal.onCancel();
  }

  public selectedMonth = signal<string>(this.getCurrentMonthString());
  public searchQuery = signal<string>('');
  public filterBank = signal<string>('ALL');
  public filterOwner = signal<string>('ALL');
  public filterSplitType = signal<string>('ALL');
  public filterCategory = signal<string>('ALL');
  public filterStatus = signal<'ALL' | 'REVIEW' | 'PENDING' | 'DONE'>('ALL');

  // Date Range Modes (Single Month, Full Year, Custom Multi-Year Range, All Time)
  public dateFilterMode = signal<'MONTH' | 'YEAR' | 'RANGE' | 'ALL'>('MONTH');
  public selectedYear = signal<string>(String(new Date().getFullYear()));
  public dateRangeStart = signal<string>('');
  public dateRangeEnd = signal<string>('');

  // All-Time Windowing & Pagination Signals
  public allTimeYearsToShow = signal<number>(1);
  public showAllTimeFull = signal<boolean>(false);

  // Table Sorting Signals
  public sortColumn = signal<'date' | 'bank' | 'paidBy' | 'description' | 'category' | 'amount' | 'split'>('date');
  public sortDirection = signal<'asc' | 'desc'>('desc');

  public toggleSort(col: 'date' | 'bank' | 'paidBy' | 'description' | 'category' | 'amount' | 'split'): void {
    if (this.sortColumn() === col) {
      this.sortDirection.update((dir) => (dir === 'asc' ? 'desc' : 'asc'));
    } else {
      this.sortColumn.set(col);
      if (col === 'date' || col === 'amount') {
        this.sortDirection.set('desc');
      } else {
        this.sortDirection.set('asc');
      }
    }
  }

  public loadMoreAllTimeYears(increment = 1): void {
    this.allTimeYearsToShow.update((y) => y + increment);
  }

  public expandAllTimeFull(): void {
    this.showAllTimeFull.set(true);
  }

  public resetAllTimeToInitial(): void {
    this.showAllTimeFull.set(false);
    this.allTimeYearsToShow.set(1);
  }

  // Google Drive State
  public isGoogleConnected = signal<boolean>(false);
  public isGoogleSyncing = signal<boolean>(false);
  public syncAction = signal<'idle' | 'push' | 'pull'>('idle');
  public lastGoogleSyncTime = signal<number | null>(null);
  public googleUserEmail = signal<string | null>(null);
  private driveToken: string | null = null;
  private tokenClient: any = null;
  private driveFileIdCache: { name: string; id: string } | null = null;
  private pendingGoogleDriveAction: (() => Promise<void> | void) | null = null;
  private readonly GDRIVE_TOKEN_KEY = 'splitboard_gdrive_token';
  private readonly GDRIVE_USER_KEY = 'splitboard_gdrive_user';

  // Computed Values
  public personOne = computed(() => this.persons()[0] || { id: 'p1', name: 'Person 1' });
  public personTwo = computed(() => this.persons()[1] || { id: 'p2', name: 'Person 2' });

  public getNextMonth(monthStr: string): string {
    if (!monthStr || !monthStr.includes('-')) return '';
    const [y, m] = monthStr.split('-').map(Number);
    const nextDate = new Date(y, m, 1);
    const ny = nextDate.getFullYear();
    const nm = String(nextDate.getMonth() + 1).padStart(2, '0');
    return `${ny}-${nm}`;
  }

  public getTransactionIncomeMonth(tx: Transaction): string {
    return tx.incomeMonth || (tx.date ? tx.date.slice(0, 7) : '');
  }

  public isTransactionInMonth(tx: Transaction, month: string): boolean {
    if (!month) return false;
    if (month === 'ALL') return true;
    if (tx.type === 'INCOME') {
      return this.getTransactionIncomeMonth(tx) === month;
    }
    return Boolean(tx.date && tx.date.startsWith(month));
  }

  public isDateInActiveRange(txDate: string): boolean {
    if (!txDate) return false;
    const mode = this.dateFilterMode();
    if (mode === 'ALL') return true;
    if (mode === 'MONTH') {
      const m = this.selectedMonth();
      return m === 'ALL' || txDate.startsWith(m);
    }
    if (mode === 'YEAR') {
      const y = this.selectedYear();
      return txDate.startsWith(y);
    }
    if (mode === 'RANGE') {
      const start = this.dateRangeStart();
      const end = this.dateRangeEnd();
      const d = txDate.slice(0, 10);
      if (start && d < start) return false;
      if (end && d > end) return false;
      return true;
    }
    return true;
  }

  public isTransactionInActiveRange(tx: Transaction): boolean {
    const mode = this.dateFilterMode();
    if (mode === 'ALL') {
      if (this.showAllTimeFull()) return true;
      const years = this.allTimeYearsToShow();
      const now = new Date();
      const cutoff = new Date(now.getFullYear() - years, now.getMonth(), now.getDate());
      const cutoffStr = cutoff.toISOString().slice(0, 10);
      return Boolean(tx.date && tx.date >= cutoffStr);
    }
    if (mode === 'MONTH') {
      const m = this.selectedMonth();
      if (m === 'ALL') return true;
      return Boolean(tx.date && tx.date.startsWith(m));
    }
    if (mode === 'YEAR') {
      const y = this.selectedYear();
      return Boolean(tx.date && tx.date.startsWith(y));
    }
    if (mode === 'RANGE') {
      return this.isDateInActiveRange(tx.date);
    }
    return true;
  }

  public isTransactionPriorToActiveRange(tx: Transaction): boolean {
    return this.isDatePriorToActiveRange(tx.date);
  }

  // Income transactions from prior months that are allocated to fund the currently selected month
  public allocatedIncomeFromPriorMonths = computed(() => {
    const mode = this.dateFilterMode();
    if (mode !== 'MONTH') return [];
    const m = this.selectedMonth();
    if (!m || m === 'ALL') return [];

    return this.transactions().filter((tx) => {
      if (tx.type !== 'INCOME') return false;
      const receiptMonth = (tx.date || '').slice(0, 7);
      return tx.incomeMonth === m && receiptMonth !== m;
    });
  });

  public allocatedIncomeFromPriorMonthsTotal = computed(() => {
    return this.allocatedIncomeFromPriorMonths().reduce((sum, tx) => sum + (Number(tx.amount) || 0), 0);
  });

  public isDatePriorToActiveRange(txDate: string): boolean {
    if (!txDate) return false;
    const mode = this.dateFilterMode();
    if (mode === 'ALL') {
      if (this.showAllTimeFull()) return false;
      const years = this.allTimeYearsToShow();
      const now = new Date();
      const cutoff = new Date(now.getFullYear() - years, now.getMonth(), now.getDate());
      const cutoffStr = cutoff.toISOString().slice(0, 10);
      return txDate.slice(0, 10) < cutoffStr;
    }
    if (mode === 'MONTH') {
      const m = this.selectedMonth();
      if (m === 'ALL') return false;
      return txDate.slice(0, 7) < m;
    }
    if (mode === 'YEAR') {
      const y = this.selectedYear();
      return txDate.slice(0, 4) < y;
    }
    if (mode === 'RANGE') {
      const start = this.dateRangeStart();
      if (!start) return false;
      return txDate.slice(0, 10) < start;
    }
    return false;
  }

  public hasMoreAllTimeHistory = computed(() => {
    if (this.dateFilterMode() !== 'ALL') return false;
    if (this.showAllTimeFull()) return false;
    const years = this.allTimeYearsToShow();
    const now = new Date();
    const cutoff = new Date(now.getFullYear() - years, now.getMonth(), now.getDate());
    const cutoffStr = cutoff.toISOString().slice(0, 10);
    return this.transactions().some((tx) => Boolean(tx.date && tx.date < cutoffStr));
  });

  public allTimeMatchingCount = computed(() => {
    if (this.dateFilterMode() !== 'ALL') return 0;
    const q = this.searchQuery().toLowerCase().trim();
    const bank = this.filterBank();
    const owner = this.filterOwner();
    const split = this.filterSplitType();
    const cat = this.filterCategory();
    const status = this.filterStatus();

    return this.transactions().filter((tx) => {
      if (bank !== 'ALL' && tx.bank !== bank) return false;
      if (owner !== 'ALL' && tx.paidBy !== owner) return false;
      if (split !== 'ALL' && tx.splitType !== split) return false;
      if (cat === 'UNCATEGORIZED' || cat === 'Uncategorized') {
        const isUncat = !tx.categoryItem || tx.categoryItem === 'Uncategorized' || tx.categoryItem === '' || !tx.categoryGroup || tx.categoryGroup === 'Uncategorized' || tx.categoryGroup === '';
        if (!isUncat) return false;
      } else if (cat !== 'ALL' && tx.categoryItem !== cat && tx.categoryGroup !== cat) {
        return false;
      }
      if (status === 'REVIEW' && !tx.isUnderReview) return false;
      if (status === 'PENDING' && tx.isDone) return false;
      if (status === 'DONE' && !tx.isDone) return false;
      if (q) {
        const matchDesc = (tx.description || '').toLowerCase().includes(q);
        const matchBank = (tx.bank || '').toLowerCase().includes(q);
        const matchNote = (tx.note || '').toLowerCase().includes(q);
        const matchCat = (tx.categoryItem || '').toLowerCase().includes(q);
        const matchGroup = (tx.categoryGroup || '').toLowerCase().includes(q);
        const matchOwner = (tx.paidBy || '').toLowerCase().includes(q);
        const matchAmount = String(tx.amount || '').includes(q);
        const matchSplit = (tx.splitType || '').toLowerCase().includes(q);
        if (!matchDesc && !matchBank && !matchNote && !matchCat && !matchGroup && !matchOwner && !matchAmount && !matchSplit) return false;
      }
      return true;
    }).length;
  });

  public uncategorizedCount = computed(() => {
    return this.transactions().filter(
      (tx) =>
        this.isTransactionInActiveRange(tx) &&
        (!tx.categoryItem ||
          tx.categoryItem === 'Uncategorized' ||
          tx.categoryItem === '' ||
          !tx.categoryGroup ||
          tx.categoryGroup === 'Uncategorized' ||
          tx.categoryGroup === '')
    ).length;
  });

  public reviewTransactionsForSelectedMonth = computed(() => {
    return this.transactions().filter(
      (tx) => this.isTransactionInActiveRange(tx) && tx.isUnderReview
    );
  });

  public availableYears = computed(() => {
    const years = new Set<string>();
    const currentYear = new Date().getFullYear();
    for (let y = currentYear - 5; y <= currentYear + 2; y++) {
      years.add(String(y));
    }
    this.transactions().forEach((tx) => {
      if (tx.date && tx.date.length >= 4) {
        years.add(tx.date.substring(0, 4));
      }
      if (tx.incomeMonth && tx.incomeMonth.length >= 4) {
        years.add(tx.incomeMonth.substring(0, 4));
      }
    });
    return Array.from(years).sort().reverse();
  });

  public availableMonths = computed(() => {
    const months = new Set<string>();
    const d = new Date();

    // Generate rolling 24 months (past 18 months to next 6 months)
    for (let offset = -18; offset <= 6; offset++) {
      const target = new Date(d.getFullYear(), d.getMonth() + offset, 1);
      const y = target.getFullYear();
      const m = String(target.getMonth() + 1).padStart(2, '0');
      months.add(`${y}-${m}`);
    }

    // Add any transaction months
    this.transactions().forEach((tx) => {
      if (tx.date && tx.date.length >= 7) {
        months.add(tx.date.substring(0, 7));
      }
      if (tx.incomeMonth && tx.incomeMonth.length >= 7) {
        months.add(tx.incomeMonth.substring(0, 7));
      }
    });

    return Array.from(months).sort().reverse();
  });

  public filteredTransactions = computed(() => {
    const q = this.searchQuery().toLowerCase().trim();
    const bank = this.filterBank();
    const owner = this.filterOwner();
    const split = this.filterSplitType();
    const cat = this.filterCategory();
    const status = this.filterStatus();

    const filtered = this.transactions()
      .filter((tx) => {
        if (!this.isTransactionInActiveRange(tx)) return false;
        if (bank !== 'ALL' && tx.bank !== bank) return false;
        if (owner !== 'ALL' && tx.paidBy !== owner) return false;
        if (split !== 'ALL' && tx.splitType !== split) return false;
        if (cat === 'UNCATEGORIZED' || cat === 'Uncategorized') {
          const isUncat = !tx.categoryItem || tx.categoryItem === 'Uncategorized' || tx.categoryItem === '' || !tx.categoryGroup || tx.categoryGroup === 'Uncategorized' || tx.categoryGroup === '';
          if (!isUncat) return false;
        } else if (cat !== 'ALL' && tx.categoryItem !== cat && tx.categoryGroup !== cat) {
          return false;
        }
        if (status === 'REVIEW' && !tx.isUnderReview) return false;
        if (status === 'PENDING' && tx.isDone) return false;
        if (status === 'DONE' && !tx.isDone) return false;
        if (q) {
          const matchDesc = (tx.description || '').toLowerCase().includes(q);
          const matchBank = (tx.bank || '').toLowerCase().includes(q);
          const matchNote = (tx.note || '').toLowerCase().includes(q);
          const matchCat = (tx.categoryItem || '').toLowerCase().includes(q);
          const matchGroup = (tx.categoryGroup || '').toLowerCase().includes(q);
          const matchOwner = (tx.paidBy || '').toLowerCase().includes(q);
          const matchAmount = String(tx.amount || '').includes(q);
          const matchSplit = (tx.splitType || '').toLowerCase().includes(q);
          if (!matchDesc && !matchBank && !matchNote && !matchCat && !matchGroup && !matchOwner && !matchAmount && !matchSplit) return false;
        }
        return true;
      });

    const col = this.sortColumn();
    const dir = this.sortDirection() === 'asc' ? 1 : -1;

    return filtered.sort((a, b) => {
      if (col === 'date') {
        const diff = (a.date || '').localeCompare(b.date || '');
        return dir * diff;
      }
      if (col === 'amount') {
        const aAmt = Number(a.amount) || 0;
        const bAmt = Number(b.amount) || 0;
        return dir * (aAmt - bAmt);
      }
      if (col === 'bank') {
        return dir * (a.bank || '').localeCompare(b.bank || '');
      }
      if (col === 'paidBy') {
        return dir * (a.paidBy || '').localeCompare(b.paidBy || '');
      }
      if (col === 'description') {
        return dir * (a.description || '').localeCompare(b.description || '');
      }
      if (col === 'category') {
        const aCat = a.categoryItem || a.categoryGroup || '';
        const bCat = b.categoryItem || b.categoryGroup || '';
        return dir * aCat.localeCompare(bCat);
      }
      if (col === 'split') {
        return dir * (a.splitType || '').localeCompare(b.splitType || '');
      }
      return 0;
    });
  });

  public calculateTxDebt(tx: Transaction, p1: string, p2: string): { p1OwesP2: number; p2OwesP1: number; p1Paid: number; p2Paid: number; p1Share: number; p2Share: number } {
    const amount = Number(tx.amount) || 0;
    if (amount <= 0) return { p1OwesP2: 0, p2OwesP1: 0, p1Paid: 0, p2Paid: 0, p1Share: 0, p2Share: 0 };

    if (!this.edIncludeInSplit() && this.isEveryDollarTransaction(tx)) {
      return { p1OwesP2: 0, p2OwesP1: 0, p1Paid: 0, p2Paid: 0, p1Share: 0, p2Share: 0 };
    }

    const isP1 = tx.paidBy === p1;
    const isP2 = tx.paidBy === p2;

    if (tx.type === 'INCOME') {
      if (tx.isCashTransfer) {
        return { p1OwesP2: 0, p2OwesP1: 0, p1Paid: 0, p2Paid: 0, p1Share: 0, p2Share: 0 };
      }
      let p1Share = 0;
      let p2Share = 0;
      if (tx.splitType === 'SELF') {
        if (isP1) p1Share = amount;
        else if (isP2) p2Share = amount;
      } else if (tx.splitType === 'OTHER') {
        if (isP1) p2Share = amount;
        else if (isP2) p1Share = amount;
      } else {
        // SPLIT (default or custom)
        if (tx.splitMode === 'EXACT' && tx.customSplitAmounts) {
          p1Share = Number(tx.customSplitAmounts[p1]) || 0;
          p2Share = Number(tx.customSplitAmounts[p2]) || 0;
        } else {
          const pct = tx.splitPercentage != null ? tx.splitPercentage : 50;
          if (isP1) {
            p1Share = parseFloat(((amount * pct) / 100).toFixed(2));
            p2Share = parseFloat((amount - p1Share).toFixed(2));
          } else if (isP2) {
            p2Share = parseFloat(((amount * pct) / 100).toFixed(2));
            p1Share = parseFloat((amount - p2Share).toFixed(2));
          } else {
            p1Share = parseFloat(((amount * 50) / 100).toFixed(2));
            p2Share = parseFloat((amount - p1Share).toFixed(2));
          }
        }
      }

      // If P1 received income split with P2, P1 holds P2's share in their account and owes it to P2!
      // If P2 received income split with P1, P2 holds P1's share in their account and owes it to P1!
      let p1OwesP2 = 0;
      let p2OwesP1 = 0;
      if (isP1) {
        p1OwesP2 = p2Share;
      } else if (isP2) {
        p2OwesP1 = p1Share;
      }

      return { p1OwesP2, p2OwesP1, p1Paid: 0, p2Paid: 0, p1Share, p2Share };
    }

    const p1Paid = isP1 ? amount : 0;
    const p2Paid = isP2 ? amount : 0;

    let p1Share = 0;
    let p2Share = 0;
    let p1OwesP2 = 0;
    let p2OwesP1 = 0;

    if (tx.isReimbursable) {
      if (tx.reimbursementStatus === 'REIMBURSED') {
        if (tx.reimbursedTo && tx.reimbursedTo !== tx.paidBy) {
          if (isP1 && tx.reimbursedTo === p2) {
            p2OwesP1 = amount;
            p2Share = amount;
          } else if (isP2 && tx.reimbursedTo === p1) {
            p1OwesP2 = amount;
            p1Share = amount;
          }
        }
      } else {
        if (isP1) p1Share = amount;
        else p2Share = amount;
      }
    } else if (tx.isCashTransfer) {
      if (tx.transferTo === p2 && isP1) {
        p2OwesP1 = amount;
        p2Share = amount;
      } else if (tx.transferTo === p1 && isP2) {
        p1OwesP2 = amount;
        p1Share = amount;
      }
    } else if (tx.splitType === 'SELF') {
      if (isP1) p1Share = amount;
      else p2Share = amount;
    } else if (tx.splitType === 'OTHER') {
      if (isP1) {
        p2Share = amount;
        p2OwesP1 = amount;
      } else {
        p1Share = amount;
        p1OwesP2 = amount;
      }
    } else {
      if (tx.splitMode === 'EXACT' && tx.customSplitAmounts) {
        p1Share = Number(tx.customSplitAmounts[p1]) || 0;
        p2Share = Number(tx.customSplitAmounts[p2]) || 0;
      } else {
        const pct = tx.splitPercentage != null ? tx.splitPercentage : 50;
        if (isP1) {
          p1Share = parseFloat(((amount * pct) / 100).toFixed(2));
          p2Share = parseFloat((amount - p1Share).toFixed(2));
        } else {
          p2Share = parseFloat(((amount * pct) / 100).toFixed(2));
          p1Share = parseFloat((amount - p2Share).toFixed(2));
        }
      }

      if (isP1) {
        p2OwesP1 = p2Share;
      } else if (isP2) {
        p1OwesP2 = p1Share;
      }
    }

    return { p1OwesP2, p2OwesP1, p1Paid, p2Paid, p1Share, p2Share };
  }

  // Current Range Settlement Calculation with Automatic Carryover from Prior Months
  public monthSettlement = computed<SettlementSummary>(() => {
    const p1 = this.personOne().name;
    const p2 = this.personTwo().name;

    let priorP1OwesP2 = 0;
    let priorP2OwesP1 = 0;

    let currP1Paid = 0;
    let currP2Paid = 0;
    let currP1TotalShare = 0;
    let currP2TotalShare = 0;
    let currP1OwesP2 = 0;
    let currP2OwesP1 = 0;

    const itemized: SettlementSummary['itemizedDetails'] = [];

    this.transactions().forEach((tx) => {
      if (!this.edIncludeInSplit() && this.isEveryDollarTransaction(tx)) {
        return; // Exclude EveryDollar transactions from split & settlement calculations
      }

      const isPrior = this.isTransactionPriorToActiveRange(tx);
      const isCurrent = this.isTransactionInActiveRange(tx);

      if (!isPrior && !isCurrent) return; // Ignore future transactions relative to active range

      const res = this.calculateTxDebt(tx, p1, p2);

      if (isPrior) {
        priorP1OwesP2 += res.p1OwesP2;
        priorP2OwesP1 += res.p2OwesP1;
      } else if (isCurrent) {
        currP1Paid += res.p1Paid;
        currP2Paid += res.p2Paid;
        if (tx.type !== 'INCOME') {
          currP1TotalShare += res.p1Share;
          currP2TotalShare += res.p2Share;
        }
        currP1OwesP2 += res.p1OwesP2;
        currP2OwesP1 += res.p2OwesP1;

        if ((tx.type !== 'INCOME' || res.p1OwesP2 > 0 || res.p2OwesP1 > 0) && (Number(tx.amount) || 0) > 0) {
          itemized.push({
            id: tx.id,
            date: tx.date,
            description: tx.description,
            paidBy: tx.paidBy,
            amount: Number(tx.amount) || 0,
            splitType: tx.splitType || 'SPLIT',
            personAShare: res.p1Share,
            personBShare: res.p2Share,
            category: tx.categoryItem
          });
        }
      }
    });

    const priorDiff = priorP2OwesP1 - priorP1OwesP2;
    const priorCarryover = parseFloat(Math.abs(priorDiff).toFixed(2));
    let carryoverDebtor = '';
    let carryoverCreditor = '';
    if (priorDiff > 0.005) {
      carryoverDebtor = p2;
      carryoverCreditor = p1;
    } else if (priorDiff < -0.005) {
      carryoverDebtor = p1;
      carryoverCreditor = p2;
    }

    const totalP1OwesP2 = priorP1OwesP2 + currP1OwesP2;
    const totalP2OwesP1 = priorP2OwesP1 + currP2OwesP1;

    const diff = totalP2OwesP1 - totalP1OwesP2;
    const netOwedAmount = parseFloat(Math.abs(diff).toFixed(2));
    let debtorName = '';
    let creditorName = '';

    if (diff > 0.005) {
      debtorName = p2;
      creditorName = p1;
    } else if (diff < -0.005) {
      debtorName = p1;
      creditorName = p2;
    }

    const thisMonthDiff = currP2OwesP1 - currP1OwesP2;
    const thisMonthNetOwed = parseFloat(Math.abs(thisMonthDiff).toFixed(2));
    let thisMonthDebtor = '';
    let thisMonthCreditor = '';
    if (thisMonthDiff > 0.005) {
      thisMonthDebtor = p2;
      thisMonthCreditor = p1;
    } else if (thisMonthDiff < -0.005) {
      thisMonthDebtor = p1;
      thisMonthCreditor = p2;
    }

    return {
      personAPaid: currP1Paid,
      personBPaid: currP2Paid,
      personAShare: currP1TotalShare,
      personBShare: currP2TotalShare,
      personAOwesPersonB: totalP1OwesP2,
      personBOwesPersonA: totalP2OwesP1,
      netOwedAmount,
      debtorName,
      creditorName,
      isSettled: netOwedAmount < 0.01,
      carryoverAmount: priorCarryover,
      carryoverDebtor,
      carryoverCreditor,
      thisMonthNetOwed,
      thisMonthDebtor,
      thisMonthCreditor,
      itemizedDetails: itemized
    };
  });

  // Track Imported Statement Batches for 1-click Undo across all months
  public importedBatches = computed<ImportedBatch[]>(() => {
    const txs = this.transactions();
    const map = new Map<string, ImportedBatch>();

    for (const tx of txs) {
      if (tx.sourceFile && tx.sourceFile !== 'Manual Entry' && tx.sourceFile !== 'Manual Cash Entry') {
        const src = tx.sourceFile;
        if (!map.has(src)) {
          map.set(src, {
            fileName: src,
            count: 0,
            minDate: tx.date || '',
            maxDate: tx.date || '',
            totalAmount: 0,
            owner: tx.paidBy || 'Shared',
            bank: tx.bank || '',
            reviewCount: 0,
            reimbursableCount: 0,
            doneCount: 0
          });
        }
        const b = map.get(src)!;
        b.count++;
        b.totalAmount += Number(tx.amount) || 0;
        if (tx.isUnderReview) b.reviewCount++;
        if (tx.isReimbursable) b.reimbursableCount++;
        if (tx.isDone) b.doneCount++;
        if (tx.paidBy && (!b.owner || b.owner === 'Shared')) b.owner = tx.paidBy;
        if (tx.bank && !b.bank) b.bank = tx.bank;
        if (tx.date && (!b.minDate || tx.date < b.minDate)) b.minDate = tx.date;
        if (tx.date && (!b.maxDate || tx.date > b.maxDate)) b.maxDate = tx.date;
      }
    }

    return Array.from(map.values());
  });

  public importedBatchesByOwner = computed<OwnerBatchesGroup[]>(() => {
    const batches = this.importedBatches();
    const p1 = this.personOne().name;
    const p2 = this.personTwo().name;
    const map = new Map<string, ImportedBatch[]>();

    for (const b of batches) {
      const owner = b.owner || 'Shared';
      if (!map.has(owner)) {
        map.set(owner, []);
      }
      map.get(owner)!.push(b);
    }

    // Ensure predictable order (Person 1, Person 2, then others)
    const result: OwnerBatchesGroup[] = [];
    const orderedOwners = Array.from(new Set([p1, p2, ...map.keys()])).filter((o) => map.has(o));

    const buildBankGroups = (items: ImportedBatch[]): BankBatchesGroup[] => {
      const bankMap = new Map<string, ImportedBatch[]>();
      for (const b of items) {
        const bank = (b.bank || '').trim() || 'Other';
        if (!bankMap.has(bank)) bankMap.set(bank, []);
        bankMap.get(bank)!.push(b);
      }
      const bankGroups: BankBatchesGroup[] = [];
      for (const [bank, bItems] of bankMap.entries()) {
        bItems.sort((a, b) => (b.maxDate || b.minDate || '').localeCompare(a.maxDate || a.minDate || ''));
        const latestDate = bItems.reduce((max, x) => {
          const d = x.maxDate || x.minDate || '';
          return d > max ? d : max;
        }, '');
        bankGroups.push({
          bank,
          count: bItems.reduce((sum, x) => sum + x.count, 0),
          totalAmount: bItems.reduce((sum, x) => sum + x.totalAmount, 0),
          reviewCount: bItems.reduce((sum, x) => sum + x.reviewCount, 0),
          latestDate,
          batches: bItems
        });
      }
      bankGroups.sort((a, b) => (b.latestDate || '').localeCompare(a.latestDate || '') || a.bank.localeCompare(b.bank));
      return bankGroups;
    };

    for (const owner of orderedOwners) {
      const items = map.get(owner)!;
      const latestDate = items.reduce((max, x) => {
        const d = x.maxDate || x.minDate || '';
        return d > max ? d : max;
      }, '');
      result.push({
        owner,
        count: items.reduce((sum, x) => sum + x.count, 0),
        totalAmount: items.reduce((sum, x) => sum + x.totalAmount, 0),
        reviewCount: items.reduce((sum, x) => sum + x.reviewCount, 0),
        latestDate,
        batches: items,
        bankGroups: buildBankGroups(items)
      });
    }

    return result;
  });

  public importedBatchesByPeriod = computed<StatementPeriodGroup[]>(() => {
    const batches = this.importedBatches();
    if (batches.length === 0) return [];

    const now = new Date();
    const cutoffDate = new Date(now.getFullYear(), now.getMonth() - 2, 1);
    const cutoffStr = `${cutoffDate.getFullYear()}-${String(cutoffDate.getMonth() + 1).padStart(2, '0')}-01`;

    const recentBatches: ImportedBatch[] = [];
    const earlierBatches: ImportedBatch[] = [];

    for (const b of batches) {
      if (!b.maxDate || b.maxDate >= cutoffStr) {
        recentBatches.push(b);
      } else {
        earlierBatches.push(b);
      }
    }

    const p1 = this.personOne().name;
    const p2 = this.personTwo().name;

    const buildOwnerGroups = (batchList: ImportedBatch[]): OwnerBatchesGroup[] => {
      const map = new Map<string, ImportedBatch[]>();
      for (const b of batchList) {
        const owner = b.owner || 'Shared';
        if (!map.has(owner)) {
          map.set(owner, []);
        }
        map.get(owner)!.push(b);
      }

      const orderedOwners = Array.from(new Set([p1, p2, ...map.keys()])).filter((o) => map.has(o));
      const res: OwnerBatchesGroup[] = [];

      for (const owner of orderedOwners) {
        const items = map.get(owner)!;
        items.sort((a, b) => (b.maxDate || b.minDate || '').localeCompare(a.maxDate || a.minDate || ''));
        const latestDate = items.reduce((max, x) => {
          const d = x.maxDate || x.minDate || '';
          return d > max ? d : max;
        }, '');
        const bankMap = new Map<string, ImportedBatch[]>();
        for (const b of items) {
          const bank = (b.bank || '').trim() || 'Other';
          if (!bankMap.has(bank)) bankMap.set(bank, []);
          bankMap.get(bank)!.push(b);
        }
        const bankGroups: BankBatchesGroup[] = [];
        for (const [bank, bItems] of bankMap.entries()) {
          bItems.sort((a, b) => (b.maxDate || b.minDate || '').localeCompare(a.maxDate || a.minDate || ''));
          const bLatest = bItems.reduce((max, x) => {
            const d = x.maxDate || x.minDate || '';
            return d > max ? d : max;
          }, '');
          bankGroups.push({
            bank,
            count: bItems.reduce((sum, x) => sum + x.count, 0),
            totalAmount: bItems.reduce((sum, x) => sum + x.totalAmount, 0),
            reviewCount: bItems.reduce((sum, x) => sum + x.reviewCount, 0),
            latestDate: bLatest,
            batches: bItems
          });
        }
        bankGroups.sort((a, b) => (b.latestDate || '').localeCompare(a.latestDate || '') || a.bank.localeCompare(b.bank));
        res.push({
          owner,
          count: items.reduce((sum, x) => sum + x.count, 0),
          totalAmount: items.reduce((sum, x) => sum + x.totalAmount, 0),
          reviewCount: items.reduce((sum, x) => sum + x.reviewCount, 0),
          latestDate,
          batches: items,
          bankGroups
        });
      }
      return res;
    };

    const result: StatementPeriodGroup[] = [];

    if (recentBatches.length > 0) {
      const ogs = buildOwnerGroups(recentBatches);
      result.push({
        period: 'recent',
        label: 'Past 3 Months',
        icon: '📅',
        count: recentBatches.length,
        totalAmount: recentBatches.reduce((sum, b) => sum + b.totalAmount, 0),
        ownerGroups: ogs
      });
    }

    if (earlierBatches.length > 0) {
      const ogs = buildOwnerGroups(earlierBatches);
      result.push({
        period: 'earlier',
        label: 'Earlier',
        icon: '🗄️',
        count: earlierBatches.length,
        totalAmount: earlierBatches.reduce((sum, b) => sum + b.totalAmount, 0),
        ownerGroups: ogs
      });
    }

    return result;
  });

  public storageService = inject(StorageService);

  public getCurrentStateBackup(): AppDataBackup {
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      persons: this.persons(),
      categoryGroups: this.categoryGroups(),
      transactions: this.transactions(),
      monthlyBudgets: this.monthlyBudgets(),
      bankConfigs: this.bankConfigs(),
      rules: this.rules(),
      excludeRules: this.excludeRules(),
      deletedSignatures: this.deletedSignatures(),
      deletedTransactions: this.deletedTransactions(),
      excludedSignatures: this.excludedSignatures(),
      excludedTransactions: this.excludedTransactions(),
      statementSnapshots: this.statementSnapshots(),
      settings: {
        currency: this.currency(),
        dateFormat: this.dateFormat(),
        fullDateFormat: this.fullDateFormat(),
        numericDateFormat: this.numericDateFormat(),
        numberFormat: this.numberFormat(),
        visibleCurrencies: this.visibleCurrencies(),
        exchangeRates: this.exchangeRates(),
        lastRatesRefresh: this.lastRatesRefresh(),
        edCurrencyRules: this.edCurrencyRules(),
        edDefaultCurrency: this.edDefaultCurrency(),
        edIncludeInSplit: this.edIncludeInSplit(),
        yearlyExchangeRates: this.yearlyExchangeRates(),
        autoSyncDrive: this.autoSyncGoogleDrive(),
        googleFileName: this.googleFileName(),
        theme: this.theme()
      }
    };
  }

  public applyBackupData(data: AppDataBackup): void {
    if (!data) return;
    if (data.persons && data.persons.length > 0) this.persons.set(data.persons);
    if (data.categoryGroups && data.categoryGroups.length > 0) {
      const cleanedGroups = data.categoryGroups.map((g) => ({
        ...g,
        items: g.items.map((it) => {
          if (it.name === 'Car Charging') return { ...it, name: 'Charging' };
          if (it.name === 'Car Maintenance') return { ...it, name: 'Maintenance' };
          if (it.name === 'Salary / Income') return { ...it, name: 'Salary' };
          if (it.name === 'Dining Out and Food Chill') return { ...it, name: 'Food and Chill' };
          if (it.name === 'Medical and Pharmacy') return { ...it, name: 'Medical' };
          return it;
        })
      }));
      this.categoryGroups.set(cleanedGroups);
    }
    if (data.transactions) {
      const cleanedTxs = data.transactions.map((tx) => {
        const updated: Transaction = {
          ...tx,
          description: this.fixMojibake(tx.description || '')
        };
        if (updated.categoryItem === 'Car Charging') updated.categoryItem = 'Charging';
        if (updated.categoryItem === 'Car Maintenance') updated.categoryItem = 'Maintenance';
        if (updated.categoryItem === 'Salary / Income') updated.categoryItem = 'Salary';
        if (updated.categoryItem === 'Dining Out and Food Chill') updated.categoryItem = 'Food and Chill';
        if (updated.categoryItem === 'Medical and Pharmacy') updated.categoryItem = 'Medical';

        // Auto-heal income/payment classification:
        const isPaymentOrInflow = /\b(zahlung|ueberweisung|überweisung)\s*(?:\/|\s+)?(?:ueberweisung|überweisung|zahlung)?\s+erhalten\b|\bbesten\s+dank\b|\bpayment\s+received\b|\bthank\s+you(?:\s+for\s+your\s+payment)?\b|\bgehalt\b|\bsalary\b|\blohn\b|\bgutschrift\b|\bzinsgutschrift\b|\bbez[uü]ge\b|\bcredit\s+transfer\s+received\b|\b(?:ueberweisung|überweisung)\s+von\b|\btransfer\s+from\b|\breceived\s+from\b|\berstattung\b|\br[uü]ckzahlung\b|\br[uü]ckerstattung\b|\bdeposit\b|\binflow\b|\beinzahlung\b|\bausgleich\s+(?:kreditkarte|abrechnungssaldo)\b|\bkartengutschrift\b|\bcashback\b|\brefund\b|\bcredit\s+card\s+payment\b/i.test(updated.description || '');
        const isExplicitExpense = /\b(direct\s+debit|lastschrift|kartenzahlung|kartenverf[uü]gung|kartenabrechnung|card\s+payment|debit\s+card|girocard|auszahlung|bargeld|entgelt|geb[uü]hr|fee|standing\s+order|dauerauftrag|überweisung\s+an|ueberweisung\s+an|transfer\s+to|payment\s+to)\b/i.test(updated.description || '');

        if (
          (updated.categoryGroup || '').toLowerCase() === 'income' ||
          (updated.categoryItem || '').toLowerCase() === 'salary' ||
          (updated.categoryItem || '').toLowerCase() === 'other income'
        ) {
          updated.type = 'INCOME';
        } else if (isPaymentOrInflow && !isExplicitExpense) {
          updated.type = 'INCOME';
          if (!updated.categoryGroup || updated.categoryGroup.toLowerCase() === 'uncategorized') {
            updated.categoryGroup = 'Income';
            updated.categoryItem = 'Other Income';
          }
        }

        return updated;
      });
      this.transactions.set(cleanedTxs);
    }
    if (data.monthlyBudgets && data.monthlyBudgets.length > 0) {
      this.monthlyBudgets.set(data.monthlyBudgets);
    }
    if (data.bankConfigs && data.bankConfigs.length > 0) {
      const unwantedDefaults = new Set(['sparkasse', 'dkb', 'ing', 'n26', 'bunq']);
      const cleaned = data.bankConfigs.filter((b) => !unwantedDefaults.has(b.name.toLowerCase()));
      const merged = cleaned.map((b) => {
        const def = DEFAULT_BANKS.find((d) => d.name.toLowerCase() === b.name.toLowerCase());
        if (def) {
          return {
            ...def,
            ...b,
            dateColName: b.dateColName || def.dateColName,
            descColName: b.descColName || def.descColName,
            descColName2: b.descColName2 || def.descColName2,
            amountColName: b.amountColName || def.amountColName,
            currencyColName: b.currencyColName || def.currencyColName,
            ignoreColName: b.ignoreColName || def.ignoreColName,
            tableEndMarker: b.tableEndMarker || def.tableEndMarker,
            maxDescLines: b.maxDescLines || def.maxDescLines,
            defaultCurrency: b.defaultCurrency || def.defaultCurrency,
            invertAmountSign: b.invertAmountSign !== undefined ? b.invertAmountSign : def.invertAmountSign
          };
        }
        return b;
      });
      for (const def of DEFAULT_BANKS) {
        if (!merged.some((b) => b.name.toLowerCase() === def.name.toLowerCase())) {
          merged.push(def);
        }
      }
      this.bankConfigs.set(merged.length > 0 ? merged : DEFAULT_BANKS);
    } else if (this.bankConfigs().length === 0) {
      this.bankConfigs.set(DEFAULT_BANKS);
    }
    if (data.rules !== undefined) {
      const sanitizedRules = (data.rules || []).map((r: any) => {
        if (r && r.paidBy) {
          const { paidBy, ...rest } = r;
          return rest;
        }
        return r;
      });
      this.rules.set(sanitizedRules);
    }
    if (data.excludeRules !== undefined) {
      this.excludeRules.set(data.excludeRules);
    }
    if (data.deletedSignatures !== undefined) {
      this.deletedSignatures.set(data.deletedSignatures);
    }
    if (data.deletedTransactions !== undefined) {
      this.deletedTransactions.set(data.deletedTransactions);
    }
    if (data.excludedSignatures !== undefined) {
      this.excludedSignatures.set(data.excludedSignatures);
    }
    if (data.excludedTransactions !== undefined) {
      this.excludedTransactions.set(data.excludedTransactions);
    }
    if (data.statementSnapshots !== undefined) {
      this.statementSnapshots.set(data.statementSnapshots);
    }
    if (data.settings) {
      if (data.settings.currency) this.currency.set(data.settings.currency);
      if (data.settings.dateFormat) {
        this.dateFormat.set(data.settings.dateFormat);
        if (data.settings.dateFormat.includes('MMMM') || data.settings.dateFormat.includes('MMM')) {
          this.fullDateFormat.set(data.settings.dateFormat);
        } else {
          this.numericDateFormat.set(data.settings.dateFormat);
        }
      }
      if (data.settings.fullDateFormat) this.fullDateFormat.set(data.settings.fullDateFormat);
      if (data.settings.numericDateFormat) this.numericDateFormat.set(data.settings.numericDateFormat);
      if (data.settings.numberFormat) this.numberFormat.set(data.settings.numberFormat);
      if (data.settings.visibleCurrencies && data.settings.visibleCurrencies.length > 0) {
        this.visibleCurrencies.set(data.settings.visibleCurrencies);
      }
      if (data.settings.exchangeRates) this.exchangeRates.set(data.settings.exchangeRates);
      if (data.settings.lastRatesRefresh) this.lastRatesRefresh.set(data.settings.lastRatesRefresh);
      if (data.settings.edCurrencyRules) this.edCurrencyRules.set(data.settings.edCurrencyRules);
      if (data.settings.edDefaultCurrency) this.edDefaultCurrency.set(data.settings.edDefaultCurrency);
      if (data.settings.edIncludeInSplit !== undefined) this.saveEdIncludeInSplit(Boolean(data.settings.edIncludeInSplit));
      if (data.settings.yearlyExchangeRates) this.yearlyExchangeRates.set(data.settings.yearlyExchangeRates);
      if (data.settings.autoSyncDrive !== undefined) this.autoSyncGoogleDrive.set(data.settings.autoSyncDrive);
      if (data.settings.googleFileName) {
        const fn = data.settings.googleFileName;
        if (fn.toLowerCase().includes('splitbunch') || fn.toLowerCase().includes('transactions_processor')) {
          this.googleFileName.set('splitboard_backup.json');
        } else {
          this.googleFileName.set(fn);
        }
      }
      if (data.settings.theme) {
        this.theme.set(data.settings.theme);
        this.applyTheme();
      }
    }
  }

  constructor() {
    // Restore locally saved EveryDollar currency rules and yearly rates
    try {
      const storedRules = localStorage.getItem(this.ED_RULES_STORAGE_KEY);
      if (storedRules) this.edCurrencyRules.set(JSON.parse(storedRules));
      const storedDef = localStorage.getItem(this.ED_DEF_CURR_STORAGE_KEY);
      if (storedDef) this.edDefaultCurrency.set(storedDef);
      const storedYearlyRates = localStorage.getItem(this.YEARLY_RATES_STORAGE_KEY);
      if (storedYearlyRates) this.yearlyExchangeRates.set(JSON.parse(storedYearlyRates));
      const storedEdIncludeInSplit = localStorage.getItem(this.ED_INCLUDE_IN_SPLIT_KEY);
      if (storedEdIncludeInSplit !== null) this.edIncludeInSplit.set(storedEdIncludeInSplit === 'true');
    } catch (_) {}

    this.initDatabasePersistence();
    this.applyTheme();

    if (this.googleFileName().toLowerCase().includes('splitbunch') || this.googleFileName().toLowerCase().includes('transactions_processor')) {
      this.googleFileName.set('splitboard_backup.json');
    }

    // Restore cached Google Drive connection & token if valid
    const savedEmail = localStorage.getItem(this.GDRIVE_USER_KEY);
    if (savedEmail) this.googleUserEmail.set(savedEmail);
    if (this.getValidDriveToken()) {
      this.isGoogleConnected.set(true);
      this.fetchGoogleAccountProfile();
    }

    this.initGoogleAuthIfPossible();
    this.fetchExchangeRates(true);

    // Auto-save effect: persists directly to native IndexedDB once initialized
    effect(() => {
      const data = this.getCurrentStateBackup();
      if (!this.isPersistenceReady) {
        return; // Guard against overwriting IndexedDB before initial hydration finishes
      }
      this.storageService.saveAllDebounced(data);
    });
  }

  private isPersistenceReady = false;

  public async initDatabasePersistence(): Promise<void> {
    try {
      await this.storageService.init();
      const dbData = await this.storageService.loadAll();
      if (dbData && dbData.transactions && dbData.transactions.length > 0) {
        this.applyBackupData(dbData);
        console.log(`[Splitboard] Hydrated ${dbData.transactions.length} transactions from IndexedDB`);
      }
      // Purge any deprecated legacy localStorage app data to free browser quota
      try {
        localStorage.removeItem('tx_processor_data_v1');
      } catch {}
    } catch (err) {
      console.error('[Splitboard] Failed to initialize IndexedDB persistence:', err);
    } finally {
      this.isPersistenceReady = true;
    }
  }

  public getCurrentMonthString(): string {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    return `${y}-${m}`;
  }

  public fixMojibake(str: string): string {
    if (!str) return '';
    return str
      .replace(/Ã¤/g, 'ä')
      .replace(/Ã¶/g, 'ö')
      .replace(/Ã¼/g, 'ü')
      .replace(/Ã„/g, 'Ä')
      .replace(/Ã–/g, 'Ö')
      .replace(/Ãœ/g, 'Ü')
      .replace(/ÃŸ/g, 'ß')
      .replace(/â‚¬/g, '€')
      .replace(/Ã©/g, 'é')
      .replace(/Ã¨/g, 'è')
      .replace(/Ã¡/g, 'á')
      .replace(/Ã /g, 'à')
      .replace(/Ã³/g, 'ó')
      .replace(/Ã±/g, 'ñ')
      .replace(/Â/g, '');
  }

  // Import Progress Draft Storage
  private readonly IDB_NAME = 'SplitboardDraftDB';
  private readonly IDB_STORE = 'drafts';
  private readonly IDB_PDF_KEY = 'current_draft_pdf';

  private openDraftDB(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB not supported'));
        return;
      }
      const request = indexedDB.open(this.IDB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(this.IDB_STORE)) {
          db.createObjectStore(this.IDB_STORE);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  public async saveDraftPdfBlob(buffer: ArrayBuffer): Promise<void> {
    try {
      const db = await this.openDraftDB();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(this.IDB_STORE, 'readwrite');
        const store = tx.objectStore(this.IDB_STORE);
        const req = store.put(buffer, this.IDB_PDF_KEY);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    } catch (err) {
      console.warn('Failed to store draft PDF in IndexedDB:', err);
    }
  }

  public async loadDraftPdfBlob(): Promise<ArrayBuffer | null> {
    try {
      const db = await this.openDraftDB();
      return await new Promise<ArrayBuffer | null>((resolve, reject) => {
        const tx = db.transaction(this.IDB_STORE, 'readonly');
        const store = tx.objectStore(this.IDB_STORE);
        const req = store.get(this.IDB_PDF_KEY);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } catch (err) {
      console.warn('Failed to load draft PDF from IndexedDB:', err);
      return null;
    }
  }

  public async clearDraftPdfBlob(): Promise<void> {
    try {
      const db = await this.openDraftDB();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(this.IDB_STORE, 'readwrite');
        const store = tx.objectStore(this.IDB_STORE);
        const req = store.delete(this.IDB_PDF_KEY);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    } catch (err) {
      console.warn('Failed to clear draft PDF from IndexedDB:', err);
    }
  }

  public loadImportDraft(): ImportDraft | null {
    try {
      const raw = localStorage.getItem(this.DRAFT_STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  public saveImportDraft(draft: ImportDraft): void {
    try {
      localStorage.setItem(this.DRAFT_STORAGE_KEY, JSON.stringify(draft));
      this.importDraft.set(draft);
    } catch (e) {
      console.error('Failed to save import draft', e);
    }
  }

  public clearImportDraft(): void {
    try {
      localStorage.removeItem(this.DRAFT_STORAGE_KEY);
      this.importDraft.set(null);
      this.clearDraftPdfBlob().catch(() => {});
    } catch (e) {
      console.error('Failed to clear import draft', e);
    }
  }

  // Rule Operations
  public addRule(rule: Omit<CategoryRule, 'id'>): void {
    const id = 'r-' + Math.random().toString(36).substr(2, 6);
    const newRule: CategoryRule = { id, ...rule };
    this.rules.update((curr) => [...curr, newRule]);
    this.showToast(`Auto-rule for "${rule.keyword}" saved`, 'success');
  }

  public updateRule(rule: CategoryRule): void {
    this.rules.update((curr) => curr.map((r) => (r.id === rule.id ? rule : r)));
    this.showToast(`Updated rule for "${rule.keyword}"`, 'success');
  }

  public deleteRule(id: string): void {
    this.rules.update((curr) => curr.filter((r) => r.id !== id));
    this.showToast('Rule removed', 'info');
  }

  // Bank Exclusion Rules Operations
  public addExcludeRule(bank: string, keyword: string): void {
    const trimmed = keyword.trim();
    if (!trimmed) return;
    const newRule: ExcludeRule = {
      id: 'ex-' + Date.now(),
      bank: bank || 'All',
      keyword: trimmed
    };
    this.excludeRules.update((curr) => [...curr, newRule]);
    this.showToast(`Added exclude rule for "${trimmed}"`, 'success');
  }

  public updateExcludeRule(rule: ExcludeRule): void {
    this.excludeRules.update((curr) => curr.map((r) => (r.id === rule.id ? rule : r)));
    this.showToast(`Updated exclude rule for "${rule.keyword}"`, 'success');
  }

  public deleteExcludeRule(id: string): void {
    this.excludeRules.update((curr) => curr.filter((r) => r.id !== id));
    this.showToast('Exclude rule removed', 'info');
  }

  // Bank Statement Config Operations
  public addBankConfig(bank: Omit<BankConfig, 'id'>): void {
    const trimmedName = bank.name.trim();
    if (!trimmedName) return;
    const id = 'bank-' + Date.now();
    const newBank: BankConfig = { id, ...bank, name: trimmedName };
    this.bankConfigs.update((curr) => [...curr, newBank]);
    this.showToast(`Configured statement reader for "${trimmedName}"`, 'success');
  }

  public updateBankConfig(bank: BankConfig): void {
    this.bankConfigs.update((curr) => curr.map((b) => (b.id === bank.id ? bank : b)));
    this.showToast(`Updated "${bank.name}" configuration`, 'success');
  }

  public deleteBankConfig(id: string): void {
    const b = this.bankConfigs().find((x) => x.id === id);
    this.bankConfigs.update((curr) => curr.filter((x) => x.id !== id));
    this.showToast(`Removed bank "${b?.name || ''}"`, 'info');
  }

  public async undoImportBatch(fileName: string): Promise<void> {
    const batch = this.importedBatches().find((b) => b.fileName === fileName);
    const count = batch ? batch.count : 'all';
    const ok = await this.showConfirm(
      'Undo Statement Import',
      `Delete all ${count} transactions imported from "${fileName}" across all months?`
    );
    if (ok) {
      const before = this.transactions().length;
      this.transactions.update((curr) => curr.filter((t) => t.sourceFile !== fileName));
      this.deleteStatementSnapshot(fileName);
      const deleted = before - this.transactions().length;
      this.showToast(`Undid import: removed ${deleted} transactions`, 'info');
    }
  }

  public isTransactionExcluded(desc: string, bank: string): boolean {
    if (!desc) return false;
    const lowerDesc = desc.toLowerCase();
    const lowerBank = (bank || '').toLowerCase();
    return this.excludeRules().some((rule) => {
      const ruleBank = (rule.bank || 'All').toLowerCase();
      const matchesBank = ruleBank === 'all' || (lowerBank && (ruleBank === lowerBank || lowerBank.includes(ruleBank) || ruleBank.includes(lowerBank)));
      const matchesKeyword = matchesRuleKeyword(lowerDesc, rule.keyword);
      return Boolean(matchesBank && matchesKeyword);
    });
  }

  public calculateRuleDiffs(
    oldRule: CategoryRule | null,
    newRule: CategoryRule,
    targetTransactions: Transaction[]
  ): RuleTxDiffItem[] {
    if (splitRuleKeywords(newRule.keyword).length === 0) return [];

    const ruleBank = (newRule.bank || 'All').toLowerCase();
    const oldNote = (oldRule?.defaultNote || '').trim();
    const newNote = (newRule.defaultNote || '').trim();

    const diffs: RuleTxDiffItem[] = [];

    for (const tx of targetTransactions) {
      const desc = (tx.description || '').toLowerCase();
      const txBank = (tx.bank || '').toLowerCase();
      const matchesBank = ruleBank === 'all' || !txBank || txBank.includes(ruleBank) || ruleBank.includes(txBank);
      const matchesKeyword = matchesRuleKeyword(desc, newRule.keyword);

      if (!matchesBank || !matchesKeyword) continue;

      const changes: RuleDiffChange[] = [];

      // 1. Category Check
      if (newRule.categoryItem && (tx.categoryItem !== newRule.categoryItem || (newRule.categoryGroup && tx.categoryGroup !== newRule.categoryGroup))) {
        changes.push({
          field: 'category',
          label: 'Category',
          from: tx.categoryItem ? `${tx.categoryGroup ? tx.categoryGroup + ' › ' : ''}${tx.categoryItem}` : 'Uncategorized',
          to: `${newRule.categoryGroup ? newRule.categoryGroup + ' › ' : ''}${newRule.categoryItem}`
        });
      }

      // 2. Split Check
      const targetSplitType = newRule.splitType || 'SPLIT';
      const isCustomTarget = newRule.splitPercentage !== undefined && newRule.splitPercentage !== 50;
      const isCustomTx = tx.splitPercentage !== undefined && tx.splitPercentage !== 50;
      if (tx.splitType !== targetSplitType || (targetSplitType === 'SPLIT' && tx.splitPercentage !== newRule.splitPercentage)) {
        changes.push({
          field: 'split',
          label: 'Split',
          from: tx.splitType ? (isCustomTx ? `Custom (${tx.splitPercentage}%)` : tx.splitType) : 'SPLIT',
          to: isCustomTarget ? `Custom (${newRule.splitPercentage}%)` : targetSplitType
        });
      }

      // 4. Note / Comment Check:
      // "also edit all current transaction that has no commet or matches the exact old comment for the rule"
      const currentNote = (tx.note || '').trim();
      const hasNoComment = !currentNote;
      const matchesOldRuleComment = Boolean(oldNote && currentNote.toLowerCase() === oldNote.toLowerCase());

      if (hasNoComment || matchesOldRuleComment) {
        if (newNote !== currentNote) {
          changes.push({
            field: 'note',
            label: 'Comment',
            from: currentNote ? `"${currentNote}"` : '(No comment)',
            to: newNote ? `"${newNote}"` : '(Cleared)'
          });
        }
      }

      // 5. Income Next Month Check
      if (newRule.incomeNextMonth && tx.type === 'INCOME') {
        const curM = (tx.date || '').slice(0, 7);
        const expectedMonth = this.getNextMonth(curM);
        if (tx.incomeMonth !== expectedMonth) {
          changes.push({
            field: 'incomeMonth',
            label: 'Income Month',
            from: tx.incomeMonth ? this.formatMonthName(tx.incomeMonth) : 'Receipt Month',
            to: this.formatMonthName(expectedMonth)
          });
        }
      }

      if (changes.length > 0) {
        const txCat = (tx.categoryItem || '').trim().toLowerCase();
        const newCat = (newRule.categoryItem || '').trim().toLowerCase();
        const oldCat = (oldRule?.categoryItem || '').trim().toLowerCase();

        let categoryStatus: 'SAME' | 'UNCATEGORIZED' | 'DIFFERENT' = 'UNCATEGORIZED';
        if (!txCat || txCat === 'uncategorized') {
          categoryStatus = 'UNCATEGORIZED';
        } else if (txCat === newCat || (oldCat && txCat === oldCat)) {
          categoryStatus = 'SAME';
        } else {
          categoryStatus = 'DIFFERENT';
        }

        diffs.push({
          tx,
          changes,
          categoryStatus,
          isSameCategory: categoryStatus === 'SAME',
          isUncategorized: categoryStatus === 'UNCATEGORIZED',
          isDifferentCategory: categoryStatus === 'DIFFERENT'
        });
      }
    }

    return diffs;
  }

  public applyRuleToTransactions(
    oldRule: CategoryRule | null,
    newRule: CategoryRule,
    diffs: RuleTxDiffItem[]
  ): void {
    const diffMap = new Map<string, RuleTxDiffItem>();
    for (const d of diffs) {
      diffMap.set(d.tx.id, d);
    }

    const oldNote = (oldRule?.defaultNote || '').trim();
    const newNote = (newRule.defaultNote || '').trim();

    this.transactions.update((txs) =>
      txs.map((tx) => {
        if (!diffMap.has(tx.id)) return tx;
        const updated = { ...tx };
        if (newRule.categoryItem) {
          updated.categoryItem = newRule.categoryItem;
          if (newRule.categoryGroup) updated.categoryGroup = newRule.categoryGroup;
        }
        if (newRule.splitType) {
          updated.splitType = newRule.splitType;
          if (newRule.splitType === 'SPLIT') {
            if (newRule.splitPercentage !== undefined) {
              updated.splitMode = 'PERCENTAGE';
              updated.splitPercentage = newRule.splitPercentage;
              delete updated.customSplitAmounts;
            } else {
              delete updated.splitPercentage;
              delete updated.customSplitAmounts;
              delete updated.splitMode;
            }
          } else {
            delete updated.splitPercentage;
            delete updated.customSplitAmounts;
            delete updated.splitMode;
          }
        }

        const currentNote = (tx.note || '').trim();
        const hasNoComment = !currentNote;
        const matchesOldRuleComment = Boolean(oldNote && currentNote.toLowerCase() === oldNote.toLowerCase());
        if (hasNoComment || matchesOldRuleComment) {
          updated.note = newNote || undefined;
        }

        if (newRule.incomeNextMonth && updated.type === 'INCOME') {
          const curM = (updated.date || '').slice(0, 7);
          updated.incomeMonth = this.getNextMonth(curM);
        }

        return updated;
      })
    );
  }

  public applyRulesToAllTransactions(): void {
    const activeRules = this.rules();
    let updatedCount = 0;

    this.transactions.update((curr) =>
      curr.map((tx) => {
        const desc = (tx.description || '').toLowerCase();
        const txBank = (tx.bank || '').toLowerCase();
        const matched = activeRules.find((r) => {
          const ruleBank = (r.bank || 'All').toLowerCase();
          const matchesBank = ruleBank === 'all' || !txBank || txBank.includes(ruleBank) || ruleBank.includes(txBank);
          const rawKw = (r.keyword || '').trim().replace(/^["']|["']$/g, '').toLowerCase();
          return matchesBank && rawKw && desc.includes(rawKw);
        });
        if (matched) {
          updatedCount++;
          const currentNote = (tx.note || '').trim();
          const oldRuleNote = (matched.defaultNote || '').trim();
          const shouldUpdateNote = !currentNote || (oldRuleNote && currentNote.toLowerCase() === oldRuleNote.toLowerCase());
          return {
            ...tx,
            categoryItem: matched.categoryItem,
            categoryGroup: matched.categoryGroup || tx.categoryGroup,
            splitType: matched.splitType || tx.splitType,
            splitPercentage: matched.splitPercentage !== undefined ? matched.splitPercentage : tx.splitPercentage,
            note: shouldUpdateNote && matched.defaultNote ? matched.defaultNote : tx.note
          };
        }
        return tx;
      })
    );

    this.showToast(`Re-applied rules across ${updatedCount} transactions`, 'success');
  }

  public toggleTheme(): void {
    const next = this.theme() === 'dark' ? 'light' : 'dark';
    this.theme.set(next);
    this.applyTheme();
  }

  private applyTheme(): void {
    if (this.theme() === 'light') {
      document.body.classList.add('light-theme');
    } else {
      document.body.classList.remove('light-theme');
    }
  }

  // Toast System
  public showToast(message: string, type: 'success' | 'error' | 'info' = 'info'): void {
    const id = 'toast-' + Math.random().toString(36).substr(2, 9);
    this.toasts.update((curr) => [...curr, { id, message, type }]);
    setTimeout(() => {
      this.toasts.update((curr) => curr.filter((t) => t.id !== id));
    }, 4000);
  }

  // Modal Dialogs
  public showConfirm(title: string, message: string): Promise<boolean> {
    return new Promise((resolve) => {
      this.confirmModal.set({ title, message, resolve });
    });
  }

  public showAlert(title: string, message: string): Promise<void> {
    return new Promise((resolve) => {
      this.alertModal.set({ title, message, resolve });
    });
  }

  // Transaction Operations
  public addTransaction(tx: Transaction): void {
    this.transactions.update((curr) => [tx, ...curr]);
    this.showToast('Transaction added', 'success');
    this.triggerAutoSyncIfEnabled();
  }

  public addTransactions(newTxs: Transaction[]): void {
    if (!newTxs || newTxs.length === 0) return;
    const newSigs = new Set(newTxs.map((t) => this.getTransactionSignature(t)));
    const newIds = new Set(newTxs.map((t) => t.id));
    this.deletedTransactions.update((curr) =>
      curr.filter((t) => !newIds.has(t.id) && !newSigs.has(this.getTransactionSignature(t)))
    );
    this.deletedSignatures.update((curr) => curr.filter((s) => !newSigs.has(s)));
    this.transactions.update((curr) => [...newTxs, ...curr]);
    this.triggerAutoSyncIfEnabled();
  }

  public updateTransaction(id: string, updates: Partial<Transaction>): void {
    this.transactions.update((curr) =>
      curr.map((tx) => (tx.id === id ? { ...tx, ...updates } : tx))
    );
    this.triggerAutoSyncIfEnabled();
  }

  public updateTransactionsBatch(updatedTxs: Transaction[]): void {
    if (!updatedTxs || updatedTxs.length === 0) return;
    const updateMap = new Map<string, Transaction>(updatedTxs.map((t) => [t.id, t]));
    this.transactions.update((curr) =>
      curr.map((tx) => updateMap.get(tx.id) || tx)
    );
    this.triggerAutoSyncIfEnabled();
  }

  public toggleTransactionReview(id: string): void {
    let nowReview = false;
    this.transactions.update((curr) =>
      curr.map((tx) => {
        if (tx.id === id) {
          nowReview = !tx.isUnderReview;
          return { ...tx, isUnderReview: nowReview };
        }
        return tx;
      })
    );
    this.showToast(nowReview ? '🔍 Flagged for review' : '✓ Review resolved', nowReview ? 'info' : 'success');
    this.triggerAutoSyncIfEnabled();
  }

  public toggleTransactionDone(id: string): void {
    let nowDone = false;
    this.transactions.update((curr) =>
      curr.map((tx) => {
        if (tx.id === id) {
          nowDone = !tx.isDone;
          return { ...tx, isDone: nowDone };
        }
        return tx;
      })
    );
    this.showToast(nowDone ? '✓ Marked as Done' : '↩ Unmarked Done', 'info');
    this.triggerAutoSyncIfEnabled();
  }

  public applyCategorySplits(originalTxId: string, splitTxs: Transaction[]): void {
    if (!splitTxs || splitTxs.length === 0) return;
    this.transactions.update((curr) => {
      const targetTx = curr.find((t) => t.id === originalTxId);
      if (!targetTx) return curr;

      const splitGroupId = targetTx.splitGroupId;
      let replaced = false;
      const result: Transaction[] = [];
      for (const tx of curr) {
        if ((splitGroupId && tx.splitGroupId === splitGroupId) || tx.id === originalTxId) {
          if (!replaced) {
            result.push(...splitTxs);
            replaced = true;
          }
        } else {
          result.push(tx);
        }
      }
      if (!replaced) {
        result.push(...splitTxs);
      }
      return result;
    });
    this.showToast(`✓ Split into ${splitTxs.length} categories`, 'success');
    this.triggerAutoSyncIfEnabled();
  }

  public mergeSplitTransactions(splitGroupId: string): void {
    if (!splitGroupId) return;
    this.transactions.update((curr) => {
      const siblings = curr.filter((t) => t.splitGroupId === splitGroupId);
      if (siblings.length === 0) return curr;

      const totalAmount = parseFloat(siblings.reduce((sum, t) => sum + (Number(t.amount) || 0), 0).toFixed(2));
      const first = siblings[0];
      const mergedTx: Transaction = {
        ...first,
        amount: totalAmount,
        splitGroupId: undefined,
        splitOriginalAmount: undefined,
        splitPartIndex: undefined,
        splitTotalParts: undefined
      };

      let inserted = false;
      const result: Transaction[] = [];
      for (const tx of curr) {
        if (tx.splitGroupId === splitGroupId) {
          if (!inserted) {
            result.push(mergedTx);
            inserted = true;
          }
        } else {
          result.push(tx);
        }
      }
      return result;
    });
    this.showToast('✓ Merged back into 1 transaction', 'info');
    this.triggerAutoSyncIfEnabled();
  }

  public deleteTransaction(id: string): void {
    const tx = this.transactions().find((t) => t.id === id);
    if (tx) {
      this.recordDeletedTransaction(tx);
    }
    this.transactions.update((curr) => curr.filter((tx) => tx.id !== id));
    this.showToast('Transaction deleted', 'info');
    this.triggerAutoSyncIfEnabled();
  }

  public clearAllTransactions(): void {
    this.transactions.set([]);
    this.showToast('All transactions cleared', 'info');
    this.triggerAutoSyncIfEnabled();
  }

  // Deduplication & Deleted Transaction Memory
  public getTransactionSignature(tx: Transaction): string {
    const d = (tx.date || '').slice(0, 10);
    const amt = Math.abs(Number(tx.amount) || 0).toFixed(2);
    const desc = (tx.description || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const bank = (tx.bank || '').trim().toLowerCase();
    return `${d}_${amt}_${desc}_${bank}`;
  }

  public recordDeletedSignature(sig: string): void {
    if (!sig) return;
    this.deletedSignatures.update((curr) => {
      if (curr.includes(sig)) return curr;
      return [...curr, sig];
    });
  }

  public recordDeletedTransaction(tx: Transaction): void {
    if (!tx) return;
    const sig = this.getTransactionSignature(tx);
    this.recordDeletedSignature(sig);
    this.deletedTransactions.update((curr) => {
      if (curr.some((t) => t.id === tx.id || this.getTransactionSignature(t) === sig)) return curr;
      return [...curr, tx];
    });
  }

  // EveryDollar Data Parsing & Import
  public parseEveryDollarTransactions(rawItems: any[]): Transaction[] {
    if (!Array.isArray(rawItems)) return [];

    // Build category map: itemName (lowercase) -> groupName
    const catMap = new Map<string, string>();
    for (const group of this.categoryGroups()) {
      for (const item of group.items) {
        catMap.set(item.name.toLowerCase().trim(), group.name);
      }
    }

    // Determine overall date range for the batch to keep the entire import together in 1 batch
    let minMonth = '';
    let maxMonth = '';
    for (const raw of rawItems) {
      if (!raw || raw.deletedAt) continue;
      const d = raw.date || (Array.isArray(raw.allocations) && raw.allocations[0]?.date);
      if (!d) continue;
      const m = String(d).slice(0, 7);
      if (!minMonth || m < minMonth) minMonth = m;
      if (!maxMonth || m > maxMonth) maxMonth = m;
    }
    const batchFileName = minMonth
      ? (minMonth === maxMonth ? `EveryDollar (${minMonth})` : `EveryDollar (${minMonth} to ${maxMonth})`)
      : `EveryDollar Import`;

    const defaultPayer = this.personOne().name;
    const result: Transaction[] = [];

    for (const raw of rawItems) {
      if (!raw || raw.deletedAt) continue;

      const baseId = raw.id
        ? (String(raw.id).startsWith('ed_') ? String(raw.id) : `ed_${raw.id}`)
        : `ed-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;

      const activeAllocations = Array.isArray(raw.allocations) && raw.allocations.length > 0
        ? raw.allocations.filter((a: any) => a && !a.deletedAt)
        : [];

      if (activeAllocations.length === 0) {
        // Non-allocated or raw transaction without allocations
        const date = raw.date ? String(raw.date).slice(0, 10) : '';
        if (!date) continue;

        const rawAmt = typeof raw.amount === 'number' ? raw.amount : parseFloat(raw.amount) || 0;
        const amount = Math.round(Math.abs(rawAmt)) / 100;
        const rawCategory = (raw.category || raw.budgetCategoryName || 'Uncategorized').trim();

        const isIncomeLike =
          rawAmt > 0 ||
          rawCategory.toLowerCase().includes('income') ||
          rawCategory.toLowerCase().includes('salary') ||
          raw.type === 'INCOME';

        const description = (raw.merchant || raw.description || rawCategory || 'EveryDollar Transaction').trim();
        const noteParts: string[] = [];
        if (raw.note) noteParts.push(String(raw.note));
        if (raw.checkNumber) noteParts.push(`Check: ${raw.checkNumber}`);
        const note = noteParts.join(' | ');

        result.push({
          id: baseId,
          date,
          amount,
          type: isIncomeLike ? 'INCOME' : 'EXPENSE',
          description,
          merchant: (raw.merchant || '').trim(),
          bank: 'EveryDollar',
          paidBy: defaultPayer,
          categoryGroup: 'Uncategorized',
          categoryItem: 'Uncategorized',
          rawCategory,
          splitType: 'SELF',
          note,
          currency: this.currency(),
          originalAmount: amount,
          originalCurrency: this.edDefaultCurrency() || 'USD',
          exchangeRate: 1.0,
          sourceFile: batchFileName
        });
      } else {
        // One or more allocations (supports EveryDollar split transactions)
        const isMultiAlloc = activeAllocations.length > 1;

        activeAllocations.forEach((alloc: any, idx: number) => {
          const date = (alloc.date ? String(alloc.date).slice(0, 10) : '') || (raw.date ? String(raw.date).slice(0, 10) : '');
          if (!date) return;

          const allocRaw = (alloc && typeof alloc.amount === 'number')
            ? alloc.amount
            : (alloc && alloc.amount !== undefined && alloc.amount !== null)
              ? parseFloat(alloc.amount) || 0
              : (typeof raw.amount === 'number' ? raw.amount : parseFloat(raw.amount) || 0);

          const amount = Math.round(Math.abs(allocRaw)) / 100;
          const rawCategory = (alloc.label || alloc.category || raw.category || raw.budgetCategoryName || 'Uncategorized').trim();

          const isIncomeLike =
            allocRaw > 0 ||
            rawCategory.toLowerCase().includes('income') ||
            rawCategory.toLowerCase().includes('salary') ||
            raw.type === 'INCOME' ||
            alloc.type === 'INCOME';

          const merchant = (alloc.merchant || raw.merchant || '').trim();
          const description = (merchant || alloc.description || raw.description || rawCategory || 'EveryDollar Transaction').trim();

          const noteParts: string[] = [];
          if (raw.note) noteParts.push(String(raw.note));
          if (alloc.note && alloc.note !== raw.note) noteParts.push(String(alloc.note));
          if (raw.checkNumber) noteParts.push(`Check: ${raw.checkNumber}`);
          if (isMultiAlloc) {
            noteParts.push(`Split ${idx + 1}/${activeAllocations.length}`);
          }
          const note = noteParts.join(' | ');

          let id = baseId;
          if (isMultiAlloc) {
            const allocSuffix = alloc.id
              ? (String(alloc.id).includes(':') ? String(alloc.id).split(':').pop() : String(alloc.id))
              : `alloc_${idx + 1}`;
            id = `${baseId}_${allocSuffix}`;
          }

          result.push({
            id,
            date,
            amount,
            type: isIncomeLike ? 'INCOME' : 'EXPENSE',
            description,
            merchant,
            bank: 'EveryDollar',
            paidBy: defaultPayer,
            categoryGroup: 'Uncategorized',
            categoryItem: 'Uncategorized',
            rawCategory,
            splitType: 'SELF',
            note,
            currency: this.currency(),
            originalAmount: amount,
            originalCurrency: this.edDefaultCurrency() || 'USD',
            exchangeRate: 1.0,
            sourceFile: batchFileName
          });
        });
      }
    }

    return result;
  }

  public lastEveryDollarImport = signal<{
    ids: string[];
    transactions: Transaction[];
    timestamp: string;
  } | null>(null);

  public importEveryDollarTransactions(newTxs: Transaction[]): { added: number; skipped: number; addedIds: string[] } {
    if (!newTxs || newTxs.length === 0) return { added: 0, skipped: 0, addedIds: [] };

    const existingIds = new Set(this.transactions().map((t) => t.id));

    const toAdd: Transaction[] = [];
    let skipped = 0;

    for (const tx of newTxs) {
      if (existingIds.has(tx.id)) {
        skipped++;
      } else {
        toAdd.push(tx);
        existingIds.add(tx.id);
      }
    }

    // If any new transaction is a split allocation of a previously imported unsplit transaction,
    // remove the stale unsplit parent transaction so it doesn't double-count.
    const staleParentIds = new Set<string>();
    for (const tx of toAdd) {
      const match = tx.id.match(/^(ed_[0-9a-fA-F-]+)_.+$/);
      if (match && existingIds.has(match[1])) {
        staleParentIds.add(match[1]);
      }
    }
    if (staleParentIds.size > 0) {
      this.transactions.update((curr) => curr.filter((t) => !staleParentIds.has(t.id)));
    }

    const addedIds = toAdd.map((t) => t.id);

    if (toAdd.length > 0) {
      this.transactions.update((curr) => [...toAdd, ...curr]);
      this.lastEveryDollarImport.set({
        ids: addedIds,
        transactions: toAdd,
        timestamp: new Date().toISOString()
      });
      this.triggerAutoSyncIfEnabled();
    }

    return { added: toAdd.length, skipped, addedIds };
  }

  public undoEveryDollarImport(ids: string[]): { removed: number } {
    if (!ids || ids.length === 0) return { removed: 0 };
    const idSet = new Set(ids);
    const before = this.transactions().length;
    this.transactions.update((curr) => curr.filter((t) => !idSet.has(t.id)));
    const removed = before - this.transactions().length;
    if (this.lastEveryDollarImport()?.ids.every((id) => idSet.has(id))) {
      this.lastEveryDollarImport.set(null);
    }
    this.triggerAutoSyncIfEnabled();
    return { removed };
  }


  public recordDeletedTransactions(txs: Transaction[]): void {
    if (!txs || txs.length === 0) return;
    const sigs = txs.map((t) => this.getTransactionSignature(t)).filter(Boolean);
    this.deletedSignatures.update((curr) => {
      const set = new Set(curr);
      sigs.forEach((s) => set.add(s));
      return Array.from(set);
    });
    this.deletedTransactions.update((curr) => {
      const set = new Set(curr.map((t) => this.getTransactionSignature(t)));
      const toAdd = txs.filter((t) => !set.has(this.getTransactionSignature(t)));
      return [...curr, ...toAdd];
    });
  }

  private normalizeDateHelper(str: string): string | null {
    if (!str) return null;
    const clean = str.trim();
    const dmyMatch = clean.match(/^(\d{1,2})[./\-](\d{1,2})[./\-](\d{2,4})/);
    if (dmyMatch) {
      const dNum = parseInt(dmyMatch[1], 10);
      const mNum = parseInt(dmyMatch[2], 10);
      let yNum = parseInt(dmyMatch[3], 10);
      if (yNum < 100) yNum += 2000;
      if (dNum >= 1 && dNum <= 31 && mNum >= 1 && mNum <= 12 && yNum >= 2000 && yNum <= 2099) {
        return `${yNum}-${mNum.toString().padStart(2, '0')}-${dNum.toString().padStart(2, '0')}`;
      }
    }
    const ymdMatch = clean.match(/^(\d{4})[./\-](\d{1,2})[./\-](\d{1,2})/);
    if (ymdMatch) {
      const yNum = parseInt(ymdMatch[1], 10);
      const mNum = parseInt(ymdMatch[2], 10);
      const dNum = parseInt(ymdMatch[3], 10);
      if (dNum >= 1 && dNum <= 31 && mNum >= 1 && mNum <= 12 && yNum >= 2000 && yNum <= 2099) {
        return `${yNum}-${mNum.toString().padStart(2, '0')}-${dNum.toString().padStart(2, '0')}`;
      }
    }
    return null;
  }

  public matchesDeletedSignature(sigRecord: string, tx: Transaction): boolean {
    if (!sigRecord || !tx) return false;
    const exactSig = this.getTransactionSignature(tx);
    if (sigRecord === exactSig) return true;

    // Parse sigRecord: ${date}_${amount}_${rest}
    const firstUnderscore = sigRecord.indexOf('_');
    if (firstUnderscore <= 0) return false;
    const secondUnderscore = sigRecord.indexOf('_', firstUnderscore + 1);
    if (secondUnderscore <= 0) return false;

    const sDateRaw = sigRecord.slice(0, firstUnderscore);
    const sAmtRaw = sigRecord.slice(firstUnderscore + 1, secondUnderscore);
    const sRest = sigRecord.slice(secondUnderscore + 1);

    // 1. Amount match (absolute amount)
    const sAmt = Math.abs(parseFloat(sAmtRaw) || 0).toFixed(2);
    const txAmt = Math.abs(Number(tx.amount) || 0).toFixed(2);
    if (sAmt !== txAmt) return false;

    // 2. Date match (normalized ISO date or raw date)
    const txIsoDate = (tx.date || '').slice(0, 10);
    const txRawDate = tx.rawDate ? tx.rawDate.trim() : '';
    const sIsoDate = this.normalizeDateHelper(sDateRaw) || sDateRaw;

    const dateMatches =
      sDateRaw === txIsoDate ||
      sDateRaw === txRawDate ||
      sIsoDate === txIsoDate ||
      sDateRaw.replace(/[^0-9]/g, '') === txIsoDate.replace(/[^0-9]/g, '');

    if (!dateMatches) return false;

    // 3. Description match
    // Strip bank suffix if present: e.g. "rewemarkt_generic bank" -> "rewemarkt"
    const lastUnderscore = sRest.lastIndexOf('_');
    const sDesc = (lastUnderscore > 0 ? sRest.slice(0, lastUnderscore) : sRest).trim().toLowerCase();
    const txDesc = (tx.description || '').trim().toLowerCase();

    if (!sDesc || !txDesc) return true;

    if (sDesc === txDesc) return true;
    if (sDesc.replace(/\s+/g, ' ') === txDesc.replace(/\s+/g, ' ')) return true;

    // Alphanumeric comparison (handles smushed words or hyphens/dashes)
    const sAlpha = sDesc.replace(/[^a-z0-9]/g, '');
    const txAlpha = txDesc.replace(/[^a-z0-9]/g, '');
    if (sAlpha && txAlpha) {
      if (sAlpha === txAlpha) return true;
      if (sAlpha.length >= 4 && (txAlpha.includes(sAlpha) || sAlpha.includes(txAlpha))) return true;
    }

    return false;
  }

  public restoreDeletedSignature(sig: string, tx?: Transaction): void {
    if (!sig) return;
    this.deletedSignatures.update((curr) =>
      curr.filter((s) => {
        if (s === sig) return false;
        if (tx && this.matchesDeletedSignature(s, tx)) return false;
        return true;
      })
    );
    this.deletedTransactions.update((curr) =>
      curr.filter((t) => {
        if (this.getTransactionSignature(t) === sig) return false;
        if (tx && t.id === tx.id) return false;
        if (tx && this.matchesDeletedSignature(sig, t)) return false;
        return true;
      })
    );
  }

  public isSignatureDeleted(sig: string, tx?: Transaction): boolean {
    if (!sig) return false;
    const list = this.deletedSignatures();
    if (list.includes(sig)) return true;
    if (tx) {
      return list.some((s) => this.matchesDeletedSignature(s, tx));
    }
    return false;
  }

  // Excluded Transaction Memory
  public matchesExcludedSignature(sigRecord: string, tx: Transaction): boolean {
    return this.matchesDeletedSignature(sigRecord, tx);
  }

  public recordExcludedSignature(sig: string): void {
    if (!sig) return;
    this.excludedSignatures.update((curr) => {
      if (curr.includes(sig)) return curr;
      return [...curr, sig];
    });
  }

  public recordExcludedTransaction(tx: Transaction): void {
    if (!tx) return;
    const sig = this.getTransactionSignature(tx);
    this.recordExcludedSignature(sig);
    this.excludedTransactions.update((curr) => {
      if (curr.some((t) => (t.id && tx.id && t.id === tx.id) || this.getTransactionSignature(t) === sig)) return curr;
      return [...curr, tx];
    });
  }

  public recordExcludedTransactions(txs: Transaction[]): void {
    if (!txs || txs.length === 0) return;
    const sigs = txs.map((t) => this.getTransactionSignature(t)).filter(Boolean);
    this.excludedSignatures.update((curr) => {
      const set = new Set(curr);
      sigs.forEach((s) => set.add(s));
      return Array.from(set);
    });
    this.excludedTransactions.update((curr) => {
      const set = new Set(curr.map((t) => this.getTransactionSignature(t)));
      const toAdd = txs.filter((t) => !set.has(this.getTransactionSignature(t)));
      return [...curr, ...toAdd];
    });
  }

  public restoreExcludedSignature(sig: string, tx?: Transaction): void {
    if (!sig && !tx) return;
    this.excludedSignatures.update((curr) =>
      curr.filter((s) => {
        if (sig && s === sig) return false;
        if (tx && this.matchesExcludedSignature(s, tx)) return false;
        return true;
      })
    );
    this.excludedTransactions.update((curr) =>
      curr.filter((t) => {
        if (sig && this.getTransactionSignature(t) === sig) return false;
        if (tx && t.id && tx.id && t.id === tx.id) return false;
        if (tx && this.matchesExcludedSignature(this.getTransactionSignature(tx), t)) return false;
        return true;
      })
    );
  }

  public isSignatureExcluded(sig: string, tx?: Transaction): boolean {
    if (!sig && !tx) return false;
    const list = this.excludedSignatures();
    if (sig && list.includes(sig)) return true;
    if (tx && list.some((s) => this.matchesExcludedSignature(s, tx))) return true;

    const txList = this.excludedTransactions();
    if (sig && txList.some((t) => this.getTransactionSignature(t) === sig)) return true;
    if (tx && txList.some((t) => (t.id && tx.id && t.id === tx.id) || (sig && this.getTransactionSignature(t) === sig) || this.matchesExcludedSignature(this.getTransactionSignature(t), tx))) return true;

    // Also check all statementSnapshots
    const snapshots = this.statementSnapshots();
    for (const snap of snapshots) {
      if (snap.excluded && snap.excluded.length > 0) {
        for (const ex of snap.excluded) {
          const exSig = this.getTransactionSignature(ex);
          if (sig && exSig === sig) return true;
          if (tx && ((ex.id && tx.id && ex.id === tx.id) || this.matchesExcludedSignature(exSig, tx))) return true;
        }
      }
    }

    return false;
  }

  // Person Operations
  public addPerson(name: string): void {
    const trimmed = name.trim();
    if (!trimmed) return;
    const id = 'p-' + Math.random().toString(36).substr(2, 6);
    this.persons.update((curr) => [...curr, { id, name: trimmed }]);
    this.showToast(`Person "${trimmed}" added`, 'success');
  }

  public updatePerson(index: number, name: string): void {
    const trimmed = name.trim();
    if (!trimmed) return;
    const oldName = this.persons()[index]?.name;
    this.persons.update((curr) => {
      const updated = [...curr];
      updated[index] = { ...updated[index], name: trimmed };
      return updated;
    });

    if (oldName && oldName !== trimmed) {
      // 1. Update existing transactions
      this.transactions.update((curr) =>
        curr.map((tx) => ({
          ...tx,
          paidBy: tx.paidBy === oldName ? trimmed : tx.paidBy,
          transferTo: tx.transferTo === oldName ? trimmed : tx.transferTo
        }))
      );

      // 2. Update category items default owner
      this.categoryGroups.update((curr) =>
        curr.map((g) => ({
          ...g,
          items: g.items.map((itm) => ({
            ...itm,
            defaultOwner: itm.defaultOwner === oldName ? trimmed : itm.defaultOwner
          }))
        }))
      );
    }
  }

  public removePerson(index: number): void {
    this.persons.update((curr) => curr.filter((_, i) => i !== index));
  }

  // Category Operations
  public addCategoryGroup(name: string, icon = '📁'): string {
    const id = 'grp-' + Math.random().toString(36).substr(2, 6);
    this.categoryGroups.update((curr) => [...curr, { id, name, icon, items: [] }]);
    this.showToast(`Category Group "${name}" created`, 'success');
    return id;
  }

  public addCategoryItem(groupId: string, name: string, plannedDefault = 0, defaultOwner?: string): void {
    const id = 'cat-' + Math.random().toString(36).substr(2, 6);
    this.categoryGroups.update((curr) =>
      curr.map((grp) =>
        grp.id === groupId
          ? {
              ...grp,
              items: [...grp.items, { id, groupId, name, plannedDefault, defaultOwner }]
            }
          : grp
      )
    );
    this.showToast(`Category "${name}" added`, 'success');
  }

  public updateCategoryGroup(groupId: string, newName: string, newIcon: string): void {
    const oldGroup = this.categoryGroups().find((g) => g.id === groupId);
    const oldName = oldGroup?.name;

    this.categoryGroups.update((curr) =>
      curr.map((grp) => (grp.id === groupId ? { ...grp, name: newName.trim(), icon: newIcon.trim() || '📁' } : grp))
    );

    // Cascade name update to transactions and rules if name changed
    if (oldName && oldName !== newName.trim()) {
      let count = 0;
      this.transactions.update((txs) =>
        txs.map((tx) => {
          if (tx.categoryGroup === oldName) {
            count++;
            return { ...tx, categoryGroup: newName.trim() };
          }
          return tx;
        })
      );
      this.rules.update((rules) =>
        rules.map((r) => (r.categoryGroup === oldName ? { ...r, categoryGroup: newName.trim() } : r))
      );
      this.showToast(`Updated "${newName}" and migrated ${count} transactions`, 'success');
    } else {
      this.showToast(`Category group updated`, 'success');
    }
  }

  public updateCategoryItem(
    groupId: string,
    itemId: string,
    newName: string,
    targetGroupId?: string,
    defaultOwner?: string
  ): void {
    let oldName = '';
    const currentGroups = this.categoryGroups();
    for (const g of currentGroups) {
      const it = g.items.find((i) => i.id === itemId);
      if (it) {
        oldName = it.name;
        break;
      }
    }

    const trimmedName = newName.trim();
    const finalGroupId = targetGroupId || groupId;

    this.categoryGroups.update((curr) => {
      let movedItem: any = null;
      // Remove from old group
      const withoutItem = curr.map((grp) => {
        const found = grp.items.find((i) => i.id === itemId);
        if (found) {
          movedItem = { ...found, name: trimmedName, groupId: finalGroupId, defaultOwner };
          return { ...grp, items: grp.items.filter((i) => i.id !== itemId) };
        }
        return grp;
      });

      if (!movedItem) return curr;

      // Add to new or same group
      return withoutItem.map((grp) => {
        if (grp.id === finalGroupId) {
          return { ...grp, items: [...grp.items, movedItem] };
        }
        return grp;
      });
    });

    // Cascade name update to past transactions and rules for seamless analytics
    if (oldName && oldName !== trimmedName) {
      let count = 0;
      this.transactions.update((txs) =>
        txs.map((tx) => {
          if (tx.categoryItem === oldName) {
            count++;
            return { ...tx, categoryItem: trimmedName };
          }
          return tx;
        })
      );
      this.rules.update((rules) =>
        rules.map((r) => (r.categoryItem === oldName ? { ...r, categoryItem: trimmedName } : r))
      );
      this.showToast(`Renamed "${oldName}" → "${trimmedName}" across ${count} transactions`, 'success');
    } else {
      this.showToast(`Category updated`, 'success');
    }
  }

  public deleteCategoryGroup(groupId: string): void {
    const grp = this.categoryGroups().find((g) => g.id === groupId);
    this.categoryGroups.update((curr) => curr.filter((g) => g.id !== groupId));
    this.showToast(`Deleted group "${grp?.name || ''}"`, 'info');
  }

  public deleteCategoryItem(groupId: string, itemId: string): void {
    this.categoryGroups.update((curr) =>
      curr.map((grp) =>
        grp.id === groupId
          ? { ...grp, items: grp.items.filter((item) => item.id !== itemId) }
          : grp
      )
    );
  }

  // Monthly Budget Operations
  public getBudgetForMonth(month: string): Record<string, number> {
    const found = this.monthlyBudgets().find((b) => b.month === month);
    if (found) return found.planned;

    // Fall back to category default planned values
    const defaults: Record<string, number> = {};
    this.categoryGroups().forEach((grp) => {
      grp.items.forEach((item) => {
        defaults[item.id] = item.plannedDefault || 0;
      });
    });
    return defaults;
  }

  public updateBudgetPlanned(month: string, categoryItemId: string, amount: number): void {
    this.monthlyBudgets.update((curr) => {
      const idx = curr.findIndex((b) => b.month === month);
      if (idx !== -1) {
        const updated = [...curr];
        updated[idx] = {
          ...updated[idx],
          planned: { ...updated[idx].planned, [categoryItemId]: amount }
        };
        return updated;
      } else {
        const defaults = this.getBudgetForMonth(month);
        defaults[categoryItemId] = amount;
        return [...curr, { month, planned: defaults }];
      }
    });
  }

  // Multi-Currency & Exchange Rates
  public getCurrencySymbol(code?: string): string {
    const c = (code || this.currency()).toUpperCase().trim();
    switch (c) {
      case 'EUR': return '€';
      case 'USD': return '$';
      case 'INR': return '₹';
      case 'GBP': return '£';
      case 'JPY': return '¥';
      case 'CAD': return 'C$';
      case 'AUD': return 'A$';
      case 'CHF': return 'CHF';
      case 'SGD': return 'S$';
      case 'AED': return 'AED';
      default: return c;
    }
  }

  public addVisibleCurrency(code: string): void {
    const clean = code.toUpperCase().trim();
    if (!clean) return;
    if (!this.visibleCurrencies().includes(clean)) {
      this.visibleCurrencies.update((curr) => [...curr, clean]);
      this.fetchExchangeRates(true);
      this.showToast(`Currency "${clean}" added`, 'success');
    }
  }

  public removeVisibleCurrency(index: number): void {
    const list = this.visibleCurrencies();
    if (list.length <= 1) return;
    const removed = list[index];
    this.visibleCurrencies.update((curr) => curr.filter((_, i) => i !== index));
    if (this.currency() === removed) {
      this.currency.set(this.visibleCurrencies()[0] || 'EUR');
    }
  }

  public getExchangeRate(from: string, to: string): number {
    const f = (from || 'EUR').toUpperCase().trim();
    const t = (to || 'EUR').toUpperCase().trim();
    if (f === t) return 1.0;

    const pair = `${f}_${t}`;
    const rates = this.exchangeRates();
    if (rates[pair]) return rates[pair];

    const revPair = `${t}_${f}`;
    if (rates[revPair] && rates[revPair] > 0) return parseFloat((1 / rates[revPair]).toFixed(6));

    // Bridge via EUR
    const fToEur = f === 'EUR' ? 1 : (rates[`${f}_EUR`] || (rates[`EUR_${f}`] ? 1 / rates[`EUR_${f}`] : null));
    const eurToT = t === 'EUR' ? 1 : (rates[`EUR_${t}`] || (rates[`${t}_EUR`] ? 1 / rates[`${t}_EUR`] : null));

    if (fToEur !== null && eurToT !== null) {
      return parseFloat((fToEur * eurToT).toFixed(6));
    }

    return 1.0;
  }

  public convertAmount(amount: number, from: string, to: string): number {
    const rate = this.getExchangeRate(from, to);
    return parseFloat((amount * rate).toFixed(2));
  }

  public async fetchExchangeRates(silent = false): Promise<void> {
    this.isFetchingRates.set(true);
    try {
      const res = await fetch('https://open.er-api.com/v6/latest/EUR');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data && data.rates) {
        const rates = data.rates;
        const newRates: Record<string, number> = { ...this.exchangeRates() };
        const currencies = Array.from(new Set([...this.visibleCurrencies(), 'EUR', 'USD', 'INR', 'GBP', 'CAD', 'AUD', 'CHF', 'JPY']));

        currencies.forEach((c1) => {
          currencies.forEach((c2) => {
            if (c1 !== c2 && rates[c1] && rates[c2]) {
              const rate = rates[c2] / rates[c1];
              newRates[`${c1}_${c2}`] = parseFloat(rate.toFixed(6));
            }
          });
        });

        this.exchangeRates.set(newRates);
        this.lastRatesRefresh.set(Date.now());
        if (!silent) this.showToast('Exchange rates updated live!', 'success');
      }
    } catch (err) {
      console.warn('Failed to fetch exchange rates:', err);
      if (!silent) this.showToast('Failed to refresh exchange rates online.', 'error');
    } finally {
      this.isFetchingRates.set(false);
    }
  }

  public saveEdCurrencyRules(rules: EveryDollarPeriodCurrencyRule[]): void {
    this.edCurrencyRules.set(rules);
    try {
      localStorage.setItem(this.ED_RULES_STORAGE_KEY, JSON.stringify(rules));
    } catch (_) {}
    this.triggerAutoSyncIfEnabled();
  }

  public saveEdDefaultCurrency(curr: string): void {
    const clean = curr.toUpperCase().trim() || 'USD';
    this.edDefaultCurrency.set(clean);
    try {
      localStorage.setItem(this.ED_DEF_CURR_STORAGE_KEY, clean);
    } catch (_) {}
    this.triggerAutoSyncIfEnabled();
  }

  public saveYearlyExchangeRates(rates: Record<string, number>): void {
    this.yearlyExchangeRates.set(rates);
    try {
      localStorage.setItem(this.YEARLY_RATES_STORAGE_KEY, JSON.stringify(rates));
    } catch (_) {}
  }

  public saveEdIncludeInSplit(val: boolean): void {
    this.edIncludeInSplit.set(val);
    try {
      localStorage.setItem(this.ED_INCLUDE_IN_SPLIT_KEY, String(val));
    } catch (_) {}
    this.triggerAutoSyncIfEnabled();
  }

  public isEveryDollarTransaction(tx: Transaction): boolean {
    if (!tx) return false;
    const bank = (tx.bank || '').trim().toLowerCase();
    if (bank === 'everydollar' || bank.includes('everydollar')) return true;
    if (tx.sourceFile && tx.sourceFile.toLowerCase().includes('everydollar')) return true;
    if (tx.id && (tx.id.startsWith('ed_') || tx.id.startsWith('ed-'))) return true;
    return false;
  }

  /**
   * Dynamically fetches or calculates the European Central Bank (ECB) yearly average exchange rate
   * for any year (e.g. 2016, 2018, 2024) using the free Frankfurter API.
   * Results are cached locally so each year/currency pair is queried at most once.
   */
  public async getYearlyAverageRate(year: string, from: string, to: string): Promise<number> {
    const f = (from || 'USD').toUpperCase().trim();
    const t = (to || this.currency()).toUpperCase().trim();
    if (f === t) return 1.0;

    const key = `${year}_${f}_${t}`;
    const cached = this.yearlyExchangeRates()[key];
    if (cached !== undefined && cached > 0) return cached;

    // Check inverse in cache
    const revKey = `${year}_${t}_${f}`;
    const revCached = this.yearlyExchangeRates()[revKey];
    if (revCached !== undefined && revCached > 0) {
      const inv = parseFloat((1 / revCached).toFixed(6));
      this.saveYearlyExchangeRates({ ...this.yearlyExchangeRates(), [key]: inv });
      return inv;
    }

    // Query Frankfurter API for historical rates across the entire year
    // Querying base=EUR guarantees coverage for all ECB currencies
    try {
      const symbolsToFetch = Array.from(new Set([f, t].filter((c) => c !== 'EUR'))).join(',');
      const url = symbolsToFetch
        ? `https://api.frankfurter.dev/v1/${year}-01-01..${year}-12-31?base=EUR&symbols=${symbolsToFetch}`
        : `https://api.frankfurter.dev/v1/${year}-01-01..${year}-12-31?base=EUR`;

      const res = await fetch(url);
      if (res.ok) {
        const data = await res.json();
        if (data && data.rates) {
          const dates = Object.keys(data.rates);
          if (dates.length > 0) {
            let total = 0;
            let count = 0;
            for (const d of dates) {
              const dayRates = data.rates[d];
              if (!dayRates) continue;

              const rateF = f === 'EUR' ? 1.0 : dayRates[f];
              const rateT = t === 'EUR' ? 1.0 : dayRates[t];

              if (typeof rateF === 'number' && rateF > 0 && typeof rateT === 'number' && rateT > 0) {
                const dayRate = rateT / rateF;
                total += dayRate;
                count++;
              }
            }

            if (count > 0) {
              const avg = parseFloat((total / count).toFixed(6));
              const updated = {
                ...this.yearlyExchangeRates(),
                [key]: avg,
                [revKey]: parseFloat((1 / avg).toFixed(6))
              };
              this.saveYearlyExchangeRates(updated);
              return avg;
            }
          }
        }
      }
    } catch (err) {
      console.warn(`[TransactionService] Could not fetch yearly average for ${year} ${f}->${t}:`, err);
    }

    // Fallback to current rate
    const fallback = this.getExchangeRate(f, t);
    const updated = { ...this.yearlyExchangeRates(), [key]: fallback };
    this.saveYearlyExchangeRates(updated);
    return fallback;
  }

  public async applyCurrencyConversionToTransactions(
    txs: Transaction[],
    rules?: EveryDollarPeriodCurrencyRule[],
    defaultCurrency?: string
  ): Promise<Transaction[]> {
    if (!txs || txs.length === 0) return [];
    const activeRules = rules !== undefined ? rules : this.edCurrencyRules();
    const defCurr = (defaultCurrency !== undefined ? defaultCurrency : this.edDefaultCurrency() || 'USD').toUpperCase().trim();
    const baseCurr = this.currency().toUpperCase().trim();

    // Identify unique year + sourceCurr pairs needing rate lookup
    const needed = new Set<string>();
    for (const tx of txs) {
      const ym = (tx.date || '').slice(0, 7);
      const year = (tx.date || '').slice(0, 4);
      let sourceCurr = defCurr;
      for (const r of activeRules) {
        if (r.fromMonth && r.toMonth && ym >= r.fromMonth && ym <= r.toMonth) {
          sourceCurr = (r.currency || defCurr).toUpperCase().trim();
          break;
        }
      }
      if (sourceCurr !== baseCurr && year) {
        needed.add(`${year}_${sourceCurr}`);
      }
    }

    // Prefetch all rates in parallel
    const rateMap = new Map<string, number>();
    await Promise.all(
      Array.from(needed).map(async (item) => {
        const [year, sourceCurr] = item.split('_');
        const rate = await this.getYearlyAverageRate(year, sourceCurr, baseCurr);
        rateMap.set(item, rate);
      })
    );

    return txs.map((tx) => {
      const ym = (tx.date || '').slice(0, 7);
      const year = (tx.date || '').slice(0, 4);
      let sourceCurr = defCurr;
      for (const r of activeRules) {
        if (r.fromMonth && r.toMonth && ym >= r.fromMonth && ym <= r.toMonth) {
          sourceCurr = (r.currency || defCurr).toUpperCase().trim();
          break;
        }
      }

      // Preserve raw face value in originalAmount
      const origAmt = tx.originalAmount !== undefined ? tx.originalAmount : tx.amount;

      if (sourceCurr === baseCurr) {
        return {
          ...tx,
          amount: origAmt,
          currency: baseCurr,
          originalAmount: origAmt,
          originalCurrency: baseCurr,
          exchangeRate: 1.0
        };
      }

      const rate = rateMap.get(`${year}_${sourceCurr}`) || this.getExchangeRate(sourceCurr, baseCurr);
      const convertedAmt = parseFloat((origAmt * rate).toFixed(2));

      return {
        ...tx,
        amount: convertedAmt,
        currency: baseCurr,
        originalAmount: origAmt,
        originalCurrency: sourceCurr,
        exchangeRate: rate
      };
    });
  }

  public async reapplyCurrencyConversionToAllEveryDollarTransactions(): Promise<number> {
    const existing = this.transactions();
    const edTxs = existing.filter((t) => t.bank === 'EveryDollar');
    if (edTxs.length === 0) return 0;

    const converted = await this.applyCurrencyConversionToTransactions(edTxs);
    const convertedMap = new Map(converted.map((t) => [t.id, t]));

    this.transactions.update((curr) =>
      curr.map((t) => (convertedMap.has(t.id) ? convertedMap.get(t.id)! : t))
    );
    this.triggerAutoSyncIfEnabled();
    return edTxs.length;
  }

  // Backup & Restore
  public async exportBackupJson(): Promise<void> {
    let data: AppDataBackup;
    try {
      // Full SELECT * directly from IndexedDB
      data = await this.storageService.exportAll();
    } catch {
      // Fallback to in-memory signals if DB not yet loaded
      data = this.getCurrentStateBackup();
    }

    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `splitboard_backup_${this.getCurrentMonthString()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    this.showToast(`Full DB Export (SELECT *) complete: ${(data.transactions || []).length} transactions exported`, 'success');
  }

  public async importBackupJson(file: File): Promise<void> {
    try {
      const text = await file.text();
      const data: AppDataBackup = JSON.parse(text);
      if (!data || typeof data !== 'object') {
        throw new Error('Invalid JSON file format');
      }

      // 1. Transactionally write into IndexedDB
      await this.storageService.importAll(data);

      // 2. Hydrate in-memory signals
      this.applyBackupData(data);

      this.showToast(`Database restored successfully! Loaded ${(data.transactions || []).length} transactions.`, 'success');
    } catch (e: any) {
      this.showToast('Error restoring backup file: ' + (e?.message || 'Invalid format'), 'error');
    }
  }

  public async verifyDatabaseIntegrity(): Promise<{ ok: boolean; message: string; dbCount: number; memoryCount: number }> {
    try {
      const count = await this.storageService.refreshStats();
      const memCount = this.transactions().length;
      const ok = count === memCount;
      const message = ok
        ? `Database is healthy! IndexedDB and in-memory state both have exactly ${count} transactions.`
        : `Discrepancy detected: IndexedDB has ${count} transactions while memory has ${memCount}.`;
      this.showToast(message, ok ? 'success' : 'info');
      return { ok, message, dbCount: count, memoryCount: memCount };
    } catch (err: any) {
      this.showToast('Integrity check failed: ' + err.message, 'error');
      return { ok: false, message: err.message, dbCount: 0, memoryCount: this.transactions().length };
    }
  }

  // Google Drive Direct Integration
  public getValidDriveToken(): string | null {
    if (this.driveToken) return this.driveToken;
    try {
      const raw = localStorage.getItem(this.GDRIVE_TOKEN_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      // Ensure token is valid for at least 60 seconds into the future
      if (parsed.token && parsed.expiresAt && parsed.expiresAt > Date.now() + 60000) {
        this.driveToken = parsed.token;
        this.isGoogleConnected.set(true);
        return this.driveToken;
      } else {
        localStorage.removeItem(this.GDRIVE_TOKEN_KEY);
        this.driveToken = null;
      }
    } catch {
      localStorage.removeItem(this.GDRIVE_TOKEN_KEY);
      this.driveToken = null;
    }
    return null;
  }

  public async fetchGoogleAccountProfile(): Promise<void> {
    const token = this.getValidDriveToken();
    if (!token) return;
    try {
      const resp = await fetch('https://www.googleapis.com/drive/v3/about?fields=user', {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (resp.ok) {
        const data = await resp.json();
        if (data.user?.emailAddress) {
          this.googleUserEmail.set(data.user.emailAddress);
          localStorage.setItem(this.GDRIVE_USER_KEY, data.user.emailAddress);
        }
      }
    } catch (e) {
      console.warn('Failed to fetch Google profile', e);
    }
  }

  private initGoogleAuthIfPossible(): boolean {
    if (typeof google === 'undefined' || !google.accounts?.oauth2) return false;
    try {
      this.tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: this.googleClientId(),
        scope: 'https://www.googleapis.com/auth/drive.file',
        callback: (response: any) => {
          if (response.error) {
            this.showToast('Google Auth Failed: ' + (response.error_description || response.error), 'error');
            this.pendingGoogleDriveAction = null;
            this.isGoogleSyncing.set(false);
            this.syncAction.set('idle');
            return;
          }
          this.driveToken = response.access_token;
          const expiresInSec = parseInt(response.expires_in, 10) || 3600;
          const expiresAt = Date.now() + expiresInSec * 1000;
          localStorage.setItem(this.GDRIVE_TOKEN_KEY, JSON.stringify({ token: this.driveToken, expiresAt }));
          this.isGoogleConnected.set(true);
          this.fetchGoogleAccountProfile();

          if (this.pendingGoogleDriveAction) {
            const nextAction = this.pendingGoogleDriveAction;
            this.pendingGoogleDriveAction = null;
            this.showToast('Connected to Google Drive! Proceeding with sync...', 'info');
            nextAction();
          } else {
            this.showToast('Connected to Google Drive!', 'success');
          }
        }
      });
      return true;
    } catch (e) {
      console.warn('Google client init failed', e);
      return false;
    }
  }

  public connectGoogleDrive(pendingAction?: () => Promise<void> | void): void {
    if (pendingAction) {
      this.pendingGoogleDriveAction = pendingAction;
    }
    if (!this.tokenClient) {
      this.initGoogleAuthIfPossible();
    }
    if (this.tokenClient) {
      const requestConfig: any = { prompt: '' };
      const email = this.googleUserEmail() || localStorage.getItem(this.GDRIVE_USER_KEY);
      if (email) {
        requestConfig.hint = email;
      }
      this.tokenClient.requestAccessToken(requestConfig);
    } else {
      this.pendingGoogleDriveAction = null;
      this.isGoogleSyncing.set(false);
      this.syncAction.set('idle');
      this.showToast('Google Auth script is loading or unavailable. Please check your connection.', 'error');
    }
  }

  public disconnectGoogleDrive(): void {
    const token = this.getValidDriveToken();
    if (token && typeof google !== 'undefined' && google.accounts?.oauth2?.revoke) {
      try {
        google.accounts.oauth2.revoke(token, () => {});
      } catch (e) {
        console.warn('Revoke failed', e);
      }
    }
    this.driveToken = null;
    this.driveFileIdCache = null;
    this.isGoogleConnected.set(false);
    this.googleUserEmail.set(null);
    localStorage.removeItem(this.GDRIVE_TOKEN_KEY);
    localStorage.removeItem(this.GDRIVE_USER_KEY);
    this.showToast('Disconnected from Google Drive.', 'info');
  }

  public async uploadToGoogleDrive(): Promise<void> {
    const token = this.getValidDriveToken();
    if (!token) {
      this.syncAction.set('push');
      this.isGoogleSyncing.set(true);
      this.connectGoogleDrive(() => this.uploadToGoogleDrive());
      return;
    }
    this.syncAction.set('push');
    this.isGoogleSyncing.set(true);
    try {
      const fileName = this.googleFileName() || 'splitboard_backup.json';
      const fileId = await this.findGoogleDriveFileId(fileName);

      const content = JSON.stringify({
        version: 1,
        exportedAt: new Date().toISOString(),
        persons: this.persons(),
        categoryGroups: this.categoryGroups(),
        transactions: this.transactions(),
        monthlyBudgets: this.monthlyBudgets(),
        bankConfigs: this.bankConfigs(),
        rules: this.rules(),
        excludeRules: this.excludeRules(),
        deletedSignatures: this.deletedSignatures(),
        deletedTransactions: this.deletedTransactions(),
        excludedSignatures: this.excludedSignatures(),
        excludedTransactions: this.excludedTransactions(),
        settings: {
          currency: this.currency(),
          dateFormat: this.dateFormat(),
          fullDateFormat: this.fullDateFormat(),
          numericDateFormat: this.numericDateFormat(),
          visibleCurrencies: this.visibleCurrencies(),
          exchangeRates: this.exchangeRates(),
          lastRatesRefresh: this.lastRatesRefresh(),
          autoSyncDrive: this.autoSyncGoogleDrive(),
          googleFileName: this.googleFileName(),
          theme: this.theme()
        }
      }, null, 2);

      const metadata = { name: fileName, mimeType: 'application/json' };
      const boundary = '-------314159265358979323846';
      const delimiter = '\r\n--' + boundary + '\r\n';
      const closeDelim = '\r\n--' + boundary + '--';

      const multipartRequestBody =
        delimiter +
        'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
        JSON.stringify(metadata) +
        delimiter +
        'Content-Type: application/json\r\n\r\n' +
        content +
        closeDelim;

      const url = fileId
        ? `https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=multipart`
        : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';
      const method = fileId ? 'PATCH' : 'POST';

      const resp = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': `multipart/related; boundary=${boundary}`
        },
        body: multipartRequestBody
      });

      if (resp.status === 401) {
        this.driveToken = null;
        localStorage.removeItem(this.GDRIVE_TOKEN_KEY);
        this.isGoogleConnected.set(false);
        throw new Error('Google session expired. Please sign in again.');
      }

      if (!resp.ok) throw new Error('Upload HTTP status ' + resp.status);
      const resJson = await resp.json();
      this.driveFileIdCache = { name: fileName, id: resJson.id };
      this.lastGoogleSyncTime.set(Date.now());
      this.showToast('Uploaded backup to Google Drive!', 'success');
    } catch (e: any) {
      this.showToast('Google Drive upload failed: ' + e.message, 'error');
    } finally {
      this.isGoogleSyncing.set(false);
      this.syncAction.set('idle');
    }
  }

  public async downloadFromGoogleDrive(): Promise<void> {
    const token = this.getValidDriveToken();
    if (!token) {
      this.syncAction.set('pull');
      this.isGoogleSyncing.set(true);
      this.connectGoogleDrive(() => this.downloadFromGoogleDrive());
      return;
    }
    this.syncAction.set('pull');
    this.isGoogleSyncing.set(true);
    try {
      const fileName = this.googleFileName() || 'splitboard_backup.json';
      let fileId = await this.findGoogleDriveFileId(fileName);
      if (!fileId && fileName !== 'splitboard_backup.json') {
        fileId = await this.findGoogleDriveFileId('splitboard_backup.json');
      }
      if (!fileId && fileName !== 'splitbunch_backup.json') {
        fileId = await this.findGoogleDriveFileId('splitbunch_backup.json');
      }
      if (!fileId && fileName !== 'transactions_processor_backup.json') {
        fileId = await this.findGoogleDriveFileId('transactions_processor_backup.json');
      }
      if (!fileId) {
        this.showToast(`File "${fileName}" not found in Google Drive.`, 'error');
        return;
      }

      const resp = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, {
        headers: { Authorization: `Bearer ${token}` }
      });

      if (resp.status === 401) {
        this.driveToken = null;
        localStorage.removeItem(this.GDRIVE_TOKEN_KEY);
        this.isGoogleConnected.set(false);
        throw new Error('Google session expired. Please sign in again.');
      }

      if (!resp.ok) throw new Error('Download HTTP status ' + resp.status);
      const data: AppDataBackup = await resp.json();

      if (data.persons) this.persons.set(data.persons);
      if (data.categoryGroups) this.categoryGroups.set(data.categoryGroups);
      if (data.transactions) this.transactions.set(data.transactions);
      if (data.monthlyBudgets) this.monthlyBudgets.set(data.monthlyBudgets);
      if (data.bankConfigs) this.bankConfigs.set(data.bankConfigs);
      if (data.rules) this.rules.set(data.rules);
      if (data.excludeRules) this.excludeRules.set(data.excludeRules);
      if (data.deletedSignatures) this.deletedSignatures.set(data.deletedSignatures);
      if (data.deletedTransactions) this.deletedTransactions.set(data.deletedTransactions);
      if (data.excludedSignatures) this.excludedSignatures.set(data.excludedSignatures);
      if (data.excludedTransactions) this.excludedTransactions.set(data.excludedTransactions);
      if (data.settings) {
        if (data.settings.currency) this.currency.set(data.settings.currency);
        if (data.settings.dateFormat) this.dateFormat.set(data.settings.dateFormat);
        if (data.settings.fullDateFormat) this.fullDateFormat.set(data.settings.fullDateFormat);
        if (data.settings.numericDateFormat) this.numericDateFormat.set(data.settings.numericDateFormat);
        if (data.settings.visibleCurrencies) this.visibleCurrencies.set(data.settings.visibleCurrencies);
        if (data.settings.exchangeRates) this.exchangeRates.set(data.settings.exchangeRates);
        if (data.settings.lastRatesRefresh !== undefined) this.lastRatesRefresh.set(data.settings.lastRatesRefresh);
        if (data.settings.autoSyncDrive !== undefined) this.autoSyncGoogleDrive.set(data.settings.autoSyncDrive);
        if (data.settings.googleFileName) {
          const fn = data.settings.googleFileName;
          if (fn.toLowerCase().includes('splitbunch') || fn.toLowerCase().includes('transactions_processor')) {
            this.googleFileName.set('splitboard_backup.json');
          } else {
            this.googleFileName.set(fn);
          }
        }
        if (data.settings.theme) {
          this.theme.set(data.settings.theme);
          this.applyTheme();
        }
      }
      this.lastGoogleSyncTime.set(Date.now());
      this.showToast('Loaded data from Google Drive!', 'success');
    } catch (e: any) {
      this.showToast('Google Drive download failed: ' + e.message, 'error');
    } finally {
      this.isGoogleSyncing.set(false);
      this.syncAction.set('idle');
    }
  }

  private async findGoogleDriveFileId(fileName: string): Promise<string | null> {
    if (this.driveFileIdCache && this.driveFileIdCache.name === fileName) {
      return this.driveFileIdCache.id;
    }
    const token = this.getValidDriveToken();
    if (!token) return null;
    const q = encodeURIComponent(`name='${fileName}' and trashed=false`);
    const resp = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (resp.status === 401) {
      this.driveToken = null;
      localStorage.removeItem(this.GDRIVE_TOKEN_KEY);
      this.isGoogleConnected.set(false);
      throw new Error('Google session expired. Please sign in again.');
    }
    if (!resp.ok) return null;
    const data = await resp.json();
    if (data.files && data.files.length > 0) {
      this.driveFileIdCache = { name: fileName, id: data.files[0].id };
      return this.driveFileIdCache.id;
    }
    return null;
  }

  private triggerAutoSyncIfEnabled(): void {
    if (this.autoSyncGoogleDrive() && this.isGoogleConnected() && this.getValidDriveToken()) {
      this.uploadToGoogleDrive();
    }
  }

  public formatNumber(val: number): string {
    const num = Math.abs(val || 0);
    const parts = num.toFixed(2).split('.');
    let integerPart = parts[0];
    const decimalPart = parts[1];

    const fmt = this.numberFormat();
    let thousandSep = ',';
    let decimalSep = '.';

    if (fmt === '1.234,56') {
      thousandSep = '.';
      decimalSep = ',';
    } else if (fmt === '1 234.56') {
      thousandSep = ' ';
      decimalSep = '.';
    } else if (fmt === '1 234,56') {
      thousandSep = ' ';
      decimalSep = ',';
    } else if (fmt === '1234.56') {
      thousandSep = '';
      decimalSep = '.';
    }

    if (thousandSep) {
      integerPart = integerPart.replace(/\B(?=(\d{3})+(?!\d))/g, thousandSep);
    }

    return (val < 0 ? '-' : '') + integerPart + decimalSep + decimalPart;
  }

  public formatCurrency(amount: number): string {
    const c = this.currency();
    const symbol = c === 'EUR' ? '€' : c === 'USD' ? '$' : c === 'INR' ? '₹' : c === 'GBP' ? '£' : c + ' ';
    return symbol + this.formatNumber(amount);
  }

  public formatDate(dateStr: string): string {
    if (!dateStr) return '';
    const fmt = this.dateFormat();
    if (fmt === 'MMMM d, yyyy' || fmt === 'd MMMM yyyy' || fmt === 'MMM d, yyyy' || fmt === 'd MMM yyyy') {
      return this.formatFullDate(dateStr);
    }
    return this.formatNumericDate(dateStr);
  }

  public formatFullDate(dateStr: string): string {
    if (!dateStr) return '';
    const clean = dateStr.slice(0, 10);
    const parts = clean.split('-');
    if (parts.length !== 3) return dateStr;

    const y = parts[0];
    const m = parts[1];
    const d = parts[2];
    const dayNum = parseInt(d, 10);
    const monthNum = parseInt(m, 10);

    const monthNames = [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December'
    ];
    const shortMonthNames = [
      'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
      'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
    ];
    const monthName = monthNames[monthNum - 1] || m;
    const shortMonth = shortMonthNames[monthNum - 1] || m;

    const fmt = this.fullDateFormat();
    if (fmt === 'd MMMM yyyy') return `${dayNum} ${monthName} ${y}`;
    if (fmt === 'MMM d, yyyy') return `${shortMonth} ${dayNum}, ${y}`;
    if (fmt === 'd MMM yyyy') return `${dayNum} ${shortMonth} ${y}`;
    return `${monthName} ${dayNum}, ${y}`;
  }

  public formatNumericDate(dateStr: string): string {
    if (!dateStr) return '';
    const clean = dateStr.slice(0, 10);
    const parts = clean.split('-');
    if (parts.length !== 3) return dateStr;

    const y = parts[0];
    const m = parts[1];
    const d = parts[2];

    const fmt = this.numericDateFormat();
    if (fmt === 'MM/dd/yyyy') return `${m}/${d}/${y}`;
    if (fmt === 'yyyy-MM-dd') return `${y}-${m}-${d}`;
    if (fmt === 'dd.MM.yyyy') return `${d}.${m}.${y}`;
    // Default: dd/MM/yyyy (Day/Month/Year)
    return `${d}/${m}/${y}`;
  }

  public parseNumericDate(input: string): string | null {
    if (!input) return null;
    const clean = input.trim();
    const parts = clean.split(/[\/\-\.\s]+/);
    if (parts.length !== 3) return null;

    let y = 0;
    let m = 0;
    let d = 0;

    const fmt = this.numericDateFormat();
    if (fmt === 'yyyy-MM-dd') {
      y = parseInt(parts[0], 10);
      m = parseInt(parts[1], 10);
      d = parseInt(parts[2], 10);
    } else if (fmt === 'MM/dd/yyyy') {
      m = parseInt(parts[0], 10);
      d = parseInt(parts[1], 10);
      y = parseInt(parts[2], 10);
    } else {
      // Default: dd/MM/yyyy or dd.MM.yyyy (Day Month Year)
      d = parseInt(parts[0], 10);
      m = parseInt(parts[1], 10);
      y = parseInt(parts[2], 10);
    }

    if (isNaN(y) || isNaN(m) || isNaN(d)) return null;
    if (y < 100) y += 2000;
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;

    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  public formatMonth(monthStr: string): string {
    if (!monthStr || monthStr === 'ALL') return monthStr;
    const parts = monthStr.split('-');
    if (parts.length !== 2) return monthStr;
    const y = parts[0];
    const m = parts[1];
    const monthNames = [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December'
    ];
    const monthName = monthNames[parseInt(m, 10) - 1] || m;
    // Wherever it's full now, keep it full! e.g. "February 2026"
    return `${monthName} ${y}`;
  }

  public formatMonthName(monthStr: string): string {
    if (!monthStr || monthStr === 'ALL') return monthStr;
    const parts = monthStr.split('-');
    if (parts.length < 2) return monthStr;
    const m = parts[1];
    const monthNames = [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December'
    ];
    return monthNames[parseInt(m, 10) - 1] || m;
  }

  public formatDateTime(timestamp: number | null): string {
    if (!timestamp) return '';
    const d = new Date(timestamp);
    const dateStr = d.toISOString().slice(0, 10);
    const formattedDate = this.formatDate(dateStr);
    const hours = String(d.getHours()).padStart(2, '0');
    const mins = String(d.getMinutes()).padStart(2, '0');
    return `${formattedDate} at ${hours}:${mins}`;
  }
}

