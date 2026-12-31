import { Component, inject, computed, signal, HostListener, ElementRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TransactionService } from '../../services/transaction.service';
import { CategoryGroup, CategoryItem, Transaction, SplitType } from '../../models';
import { CategorySelectComponent } from '../category-select/category-select';
import { AnalyticsSearchComponent } from '../analytics-search/analytics-search';

interface CategoryItemSummary {
  id: string;
  name: string;
  planned: number;
  actual: number;
  remaining: number;
  percentage: number;
  defaultOwner?: string;
  isFund?: boolean;
  startingBalance?: number;
  totalAvailable?: number;
  reviewCount?: number;
}

interface CategoryGroupSummary {
  id: string;
  name: string;
  icon: string;
  plannedTotal: number;
  actualTotal: number;
  remainingTotal: number;
  reviewCount?: number;
  items: CategoryItemSummary[];
}

@Component({
  selector: 'app-budget-dashboard',
  standalone: true,
  imports: [CommonModule, FormsModule, CategorySelectComponent, AnalyticsSearchComponent],
  templateUrl: './budget-dashboard.html',
  styleUrl: './budget-dashboard.css'
})
export class BudgetDashboardComponent {
  public service = inject(TransactionService);
  public Math = Math;

  public selectedMonth = signal<string>(
    this.service.selectedMonth() === 'ALL' ? this.service.getCurrentMonthString() : this.service.selectedMonth()
  );
  public isMonthPickerOpen = signal<boolean>(false);
  public pickerYear = signal<number>(
    parseInt((this.service.selectedMonth() === 'ALL' ? this.service.getCurrentMonthString() : this.service.selectedMonth()).split('-')[0], 10)
  );
  public monthsList = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // Dashboard Search State
  public searchQuery = signal<string>('');
  public viewMode = signal<'remaining' | 'spent'>('remaining');
  public isEditMode = signal<boolean>(false);

  public toggleEditMode(): void {
    this.isEditMode.update((v) => !v);
  }

  // Upcoming Natural Language Analytics Banner
  public showUpcomingBanner = signal<boolean>(
    typeof localStorage !== 'undefined' ? localStorage.getItem('sb_dismiss_nl_analytics') !== 'true' : true
  );

  public dismissUpcomingBanner(): void {
    this.showUpcomingBanner.set(false);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('sb_dismiss_nl_analytics', 'true');
    }
  }

  // Quick Add Item inline
  public activeAddingGroupId = signal<string | null>(null);
  public newCategoryItemName = signal<string>('');

  public expandedItemKeys = signal<Set<string>>(new Set());

  public isItemExpanded(groupId: string, itemName: string): boolean {
    return this.expandedItemKeys().has(`${groupId}::${itemName}`);
  }

  public toggleItemExpand(groupId: string, itemName: string): void {
    const key = `${groupId}::${itemName}`;
    this.expandedItemKeys.update((keys) => {
      const next = new Set(keys);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }

  public expandAllItems(): void {
    const allKeys = new Set<string>();
    for (const grp of this.activeGroupSummaries()) {
      for (const item of grp.items) {
        if (item.actual > 0) {
          allKeys.add(`${grp.id}::${item.name}`);
        }
      }
    }
    this.expandedItemKeys.set(allKeys);
  }

  public collapseAllItems(): void {
    this.expandedItemKeys.set(new Set());
  }

  public isAllExpanded = computed<boolean>(() => {
    const activeItemsCount = this.activeGroupSummaries().reduce(
      (sum, g) => sum + g.items.filter((i) => i.actual > 0).length,
      0
    );
    return activeItemsCount > 0 && this.expandedItemKeys().size >= activeItemsCount;
  });

  // Expanded Item Transactions Sorting & Filtering
  public expandedTableSearch = signal<string>('');
  public expandedTableOwnerFilter = signal<string>('ALL');
  public expandedTableSplitFilter = signal<string>('ALL');
  public expandedTableStatusFilter = signal<'ALL' | 'REVIEW'>('ALL');
  public expandedTableSortField = signal<'date' | 'description' | 'category' | 'paidBy' | 'splitType' | 'amount' | 'note'>('date');
  public expandedTableSortAsc = signal<boolean>(false);

  public toggleExpandedSort(field: 'date' | 'description' | 'category' | 'paidBy' | 'splitType' | 'amount' | 'note'): void {
    if (this.expandedTableSortField() === field) {
      this.expandedTableSortAsc.update((asc) => !asc);
    } else {
      this.expandedTableSortField.set(field);
      this.expandedTableSortAsc.set(field === 'description' || field === 'category' || field === 'paidBy' || field === 'note');
    }
  }

  public clearExpandedTableFilters(): void {
    this.expandedTableSearch.set('');
    this.expandedTableOwnerFilter.set('ALL');
    this.expandedTableSplitFilter.set('ALL');
    this.expandedTableStatusFilter.set('ALL');
  }

  public getExpandedFilteredTransactions(groupId: string, itemName: string): Transaction[] {
    let txs = this.getItemTransactions(groupId, itemName);

    const q = this.expandedTableSearch().toLowerCase().trim();
    if (q) {
      txs = txs.filter((t) =>
        (t.description || '').toLowerCase().includes(q) ||
        (t.merchant || '').toLowerCase().includes(q) ||
        (t.bank || '').toLowerCase().includes(q) ||
        (t.note || '').toLowerCase().includes(q) ||
        (t.rawCategory || '').toLowerCase().includes(q) ||
        String(t.amount).includes(q)
      );
    }

    const owner = this.expandedTableOwnerFilter();
    if (owner !== 'ALL') {
      txs = txs.filter((t) => t.paidBy === owner);
    }

    const split = this.expandedTableSplitFilter();
    if (split !== 'ALL') {
      txs = txs.filter((t) => t.splitType === split);
    }

    const status = this.expandedTableStatusFilter();
    if (status === 'REVIEW') {
      txs = txs.filter((t) => t.isUnderReview);
    }

    const field = this.expandedTableSortField();
    const asc = this.expandedTableSortAsc();

    return [...txs].sort((a, b) => {
      let cmp = 0;
      if (field === 'date') {
        cmp = (a.date || '').localeCompare(b.date || '');
      } else if (field === 'description') {
        cmp = (a.description || '').localeCompare(b.description || '');
      } else if (field === 'category') {
        cmp = (a.categoryItem || '').localeCompare(b.categoryItem || '');
      } else if (field === 'paidBy') {
        cmp = (a.paidBy || '').localeCompare(b.paidBy || '');
      } else if (field === 'splitType') {
        cmp = (a.splitType || '').localeCompare(b.splitType || '');
      } else if (field === 'amount') {
        cmp = (a.amount || 0) - (b.amount || 0);
      } else if (field === 'note') {
        cmp = (a.note || '').localeCompare(b.note || '');
      }
      return asc ? cmp : -cmp;
    });
  }

  private isOpeningSavings(tx: Transaction): boolean {
    const desc = (tx.description || '').toLowerCase();
    return desc.includes('savings from everydollar') || desc.includes('saving from everydollar');
  }

  private isExpenseCategoryIncome(tx: Transaction): boolean {
    if (tx.type !== 'INCOME') return false;
    const cat = (tx.categoryItem || '').trim();
    if (!cat || cat.toLowerCase() === 'uncategorized') return false;
    const grp = (tx.categoryGroup || '').trim().toLowerCase();
    if (grp.includes('income')) return false;
    const matchedGroup = this.service.categoryGroups().find((g) => g.items.some((i) => i.name === cat));
    if (!matchedGroup) return false;
    return !matchedGroup.name.toLowerCase().includes('income');
  }

  public getItemTransactions(groupId: string, itemName: string): Transaction[] {
    const month = this.selectedMonth();
    const monthTxs = this.service.transactions().filter(
      (tx) => this.service.isTransactionInMonth(tx, month) && !tx.isCashTransfer && tx.type !== 'TRANSFER'
    );

    let baseTxs: Transaction[] = [];

    if (groupId === 'grp-income') {
      baseTxs = monthTxs.filter((tx) => {
        if (tx.type !== 'INCOME' || this.isExpenseCategoryIncome(tx) || this.isOpeningSavings(tx)) return false;
        const cat = (tx.categoryItem || '').trim().toLowerCase();
        const desc = (tx.description || '').trim().toLowerCase();
        const target = itemName.trim().toLowerCase();
        if (target === 'other income') {
          return !cat || cat === 'uncategorized' || cat === 'other income' || desc === 'other income';
        }
        const label = ((!cat || cat === 'uncategorized') ? (desc || 'other income') : cat).toLowerCase();
        return label === target || cat === target || desc === target;
      });
    } else if (groupId === 'grp-uncategorized' || itemName.toLowerCase() === 'uncategorized') {
      baseTxs = monthTxs.filter((tx) => {
        if (tx.type === 'INCOME') return false;
        if (tx.isReimbursable && tx.reimbursementStatus === 'REIMBURSED') return false;
        const cat = (tx.categoryItem || '').trim().toLowerCase();
        return !cat || cat === 'uncategorized';
      });
    } else {
      baseTxs = monthTxs.filter((tx) => {
        if (tx.type === 'INCOME' && !this.isExpenseCategoryIncome(tx)) return false;
        if (tx.isReimbursable && tx.reimbursementStatus === 'REIMBURSED') return false;
        const cat = (tx.categoryItem || '').trim().toLowerCase();
        return cat === itemName.trim().toLowerCase();
      });
    }

    const q = this.searchQuery().toLowerCase().trim();
    if (q) {
      const itemMatches = itemName.toLowerCase().includes(q) || groupId.toLowerCase().includes(q);
      if (!itemMatches) {
        return baseTxs.filter((tx) =>
          (tx.description || '').toLowerCase().includes(q) ||
          (tx.note || '').toLowerCase().includes(q) ||
          (tx.bank || '').toLowerCase().includes(q) ||
          (tx.paidBy || '').toLowerCase().includes(q) ||
          (tx.merchant || '').toLowerCase().includes(q) ||
          String(tx.amount).includes(q)
        );
      }
    }

    return baseTxs;
  }

  public onInlineCategoryChange(tx: Transaction, itemCategoryName: string, groupName?: string): void {
    if (!itemCategoryName) {
      this.service.updateTransaction(tx.id, {
        categoryGroup: undefined,
        categoryItem: undefined
      });
      this.service.showToast('Transaction uncategorized', 'info');
      return;
    }

    let parentGroupName: string | undefined = groupName;
    if (!parentGroupName) {
      const existingGrp = this.service.categoryGroups().find((g) => g.name === tx.categoryGroup);
      if (existingGrp && existingGrp.items.some((i) => i.name === itemCategoryName)) {
        parentGroupName = existingGrp.name;
      } else {
        for (const grp of this.service.categoryGroups()) {
          if (grp.items.some((i) => i.name === itemCategoryName)) {
            parentGroupName = grp.name;
            break;
          }
        }
      }
    }

    const isIncomeGroup = (parentGroupName || '').toLowerCase().includes('income');
    const isReimbCategory = itemCategoryName.toLowerCase().includes('reimburse');

    this.service.updateTransaction(tx.id, {
      type: isIncomeGroup ? 'INCOME' : tx.type,
      categoryGroup: parentGroupName || tx.categoryGroup,
      categoryItem: itemCategoryName,
      isReimbursable: isReimbCategory ? true : tx.isReimbursable,
      reimbursementStatus: isReimbCategory ? (tx.reimbursementStatus || 'PENDING') : tx.reimbursementStatus
    });
    this.service.showToast(`Updated to "${itemCategoryName}"`, 'success');
  }

  public toggleTxOwner(tx: Transaction): void {
    const p1 = this.service.personOne().name;
    const p2 = this.service.personTwo().name;
    const newOwner = tx.paidBy === p1 ? p2 : p1;
    this.service.updateTransaction(tx.id, { paidBy: newOwner });
    this.service.showToast(`Owner changed to ${newOwner}`, 'info');
  }

  public cycleTxSplit(tx: Transaction): void {
    const splits: SplitType[] = ['SELF', 'SPLIT', 'OTHER'];
    const currentIdx = splits.indexOf(tx.splitType || 'SPLIT');
    const nextSplit = splits[(currentIdx + 1) % splits.length];
    this.service.updateTransaction(tx.id, { splitType: nextSplit });
    this.service.showToast(`Split set to ${nextSplit}`, 'info');
  }

  public toggleTxReview(tx: Transaction): void {
    this.service.toggleTransactionReview(tx.id);
  }

  public onInlineNoteChange(tx: Transaction, note?: string): void {
    const trimmed = (note || '').trim() || undefined;
    const currentStoredTx = this.service.transactions().find((t) => t.id === tx.id);
    if (currentStoredTx && currentStoredTx.note === trimmed) {
      return;
    }
    this.service.updateTransaction(tx.id, { note: trimmed });
  }

  public trackTx(_index: number, tx: Transaction): string {
    return tx.id;
  }

  public trackGroupSummary(_index: number, grp: CategoryGroupSummary): string {
    return grp.id;
  }

  public trackItemSummary(_index: number, item: CategoryItemSummary): string {
    return item.name;
  }

  public showAllMatchingTransactions = signal<boolean>(false);

  public toggleShowAllMatching(): void {
    this.showAllMatchingTransactions.update((v) => !v);
  }

  public monthTransactions = computed<Transaction[]>(() => {
    const month = this.selectedMonth();
    return this.service.transactions().filter(
      (tx) => this.service.isTransactionInMonth(tx, month)
    );
  });

  public matchingMonthTransactions = computed<Transaction[]>(() => {
    const q = this.searchQuery().toLowerCase().trim();
    const txs = this.monthTransactions();
    if (!q) return [];
    return txs.filter((t) =>
      (t.description || '').toLowerCase().includes(q) ||
      (t.merchant || '').toLowerCase().includes(q) ||
      (t.note || '').toLowerCase().includes(q) ||
      (t.bank || '').toLowerCase().includes(q) ||
      (t.categoryItem || '').toLowerCase().includes(q) ||
      (t.categoryGroup || '').toLowerCase().includes(q) ||
      (t.paidBy || '').toLowerCase().includes(q) ||
      String(t.amount).includes(q)
    );
  });

  public isPastMonth = computed(() => {
    return this.selectedMonth() < this.service.getCurrentMonthString();
  });

  public isFutureMonth = computed(() => {
    return this.selectedMonth() > this.service.getCurrentMonthString();
  });

  public isBalanced = computed(() => {
    return Math.abs(this.budgetTotals().plannedRemaining) < 0.01;
  });

  public toggleViewMode(): void {
    this.viewMode.update((v) => (v === 'remaining' ? 'spent' : 'remaining'));
  }

  public prevMonth(): void {
    const [y, m] = this.selectedMonth().split('-').map(Number);
    const d = new Date(y, m - 2, 1);
    const mStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    this.selectedMonth.set(mStr);
    this.service.selectedMonth.set(mStr);
  }

  public nextMonth(): void {
    const [y, m] = this.selectedMonth().split('-').map(Number);
    const d = new Date(y, m, 1);
    const mStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    this.selectedMonth.set(mStr);
    this.service.selectedMonth.set(mStr);
  }

  private elementRef = inject(ElementRef);

  @HostListener('document:click', ['$event'])
  public onDocumentClick(event: MouseEvent): void {
    if (this.isMonthPickerOpen()) {
      const container = this.elementRef.nativeElement.querySelector('.everydollar-month-container');
      if (container && !container.contains(event.target as Node)) {
        this.isMonthPickerOpen.set(false);
      }
    }
  }

  public goToToday(): void {
    const current = this.service.getCurrentMonthString();
    this.selectedMonth.set(current);
    this.service.selectedMonth.set(current);
    this.pickerYear.set(new Date().getFullYear());
    this.isMonthPickerOpen.set(false);
  }

  public toggleMonthPicker(): void {
    this.isMonthPickerOpen.update((v) => !v);
    if (this.isMonthPickerOpen()) {
      const [y] = this.selectedMonth().split('-').map(Number);
      this.pickerYear.set(y);
    }
  }

  public prevYear(): void {
    this.pickerYear.update((y) => y - 1);
  }

  public nextYear(): void {
    this.pickerYear.update((y) => y + 1);
  }

  public selectMonth(monthIndex: number): void {
    const mStr = `${this.pickerYear()}-${String(monthIndex + 1).padStart(2, '0')}`;
    this.selectedMonth.set(mStr);
    this.service.selectedMonth.set(mStr);
    this.isMonthPickerOpen.set(false);
  }

  public isMonthSelected(monthIndex: number): boolean {
    const mStr = `${this.pickerYear()}-${String(monthIndex + 1).padStart(2, '0')}`;
    return this.selectedMonth() === mStr;
  }

  public hasMonthData(monthIndex: number): boolean {
    const mStr = `${this.pickerYear()}-${String(monthIndex + 1).padStart(2, '0')}`;
    return this.service.transactions().some((tx) => tx.date && tx.date.startsWith(mStr));
  }

  // Active Category Details Drawer
  public activeCategoryItem = signal<CategoryItem | null>(null);

  public openCategoryDrawer(item: CategoryItem): void {
    this.activeCategoryItem.set(item);
  }

  public closeCategoryDrawer(): void {
    this.activeCategoryItem.set(null);
  }


  public startAddingItem(groupId: string): void {
    this.activeAddingGroupId.set(groupId);
    this.newCategoryItemName.set('');
  }

  public cancelAddingItem(): void {
    this.activeAddingGroupId.set(null);
    this.newCategoryItemName.set('');
  }

  public saveNewItem(groupId: string): void {
    const name = this.newCategoryItemName().trim();
    if (!name) return;
    this.service.addCategoryItem(groupId, name);
    this.activeAddingGroupId.set(null);
    this.newCategoryItemName.set('');
  }

  // Pure Actuals Budget Computation
  public groupSummaries = computed<CategoryGroupSummary[]>(() => {
    const month = this.selectedMonth();
    const txsInMonth = this.service.transactions().filter(
      (tx) => this.service.isTransactionInMonth(tx, month)
    );

    // Compute actuals and review counts per category (excluding cash transfers and reimbursed expenses)
    const actualsMap: Record<string, number> = {};
    const reviewsMap: Record<string, number> = {};
    let uncategorizedTotal = 0;
    let uncategorizedReviewCount = 0;
    const knownCategories = new Set<string>();

    this.service.categoryGroups().forEach((g) => {
      g.items.forEach((it) => knownCategories.add(it.name));
    });

    const otherCategoriesMap: Record<string, { actual: number; reviewCount: number }> = {};

    txsInMonth.forEach((tx) => {
      if (tx.isReimbursable && tx.reimbursementStatus === 'REIMBURSED') return;
      if (tx.isCashTransfer || tx.type === 'TRANSFER') return;

      const isCategoryRefund = this.isExpenseCategoryIncome(tx);
      if (tx.type === 'INCOME' && !isCategoryRefund) return;

      const amt = Number(tx.amount) || 0;
      if (amt <= 0) return;
      const signedAmt = isCategoryRefund ? -amt : amt;

      const cat = (tx.categoryItem || '').trim();
      const isRev = !!tx.isUnderReview;

      if (!cat || cat.toLowerCase() === 'uncategorized') {
        uncategorizedTotal += signedAmt;
        if (isRev) uncategorizedReviewCount++;
      } else if (knownCategories.has(cat)) {
        actualsMap[cat] = (actualsMap[cat] || 0) + signedAmt;
        if (isRev) reviewsMap[cat] = (reviewsMap[cat] || 0) + 1;
      } else {
        if (!otherCategoriesMap[cat]) {
          otherCategoriesMap[cat] = { actual: 0, reviewCount: 0 };
        }
        otherCategoriesMap[cat].actual += signedAmt;
        if (isRev) otherCategoriesMap[cat].reviewCount++;
      }
    });

    // Collect income (excluding incomes assigned to expense categories as refunds)
    const incomeMap: Record<string, { actual: number; reviewCount: number }> = {};
    let incomeTotal = 0;
    let incomeReviewCount = 0;
    txsInMonth.forEach((tx) => {
      if (tx.isCashTransfer || tx.type === 'TRANSFER' || this.isOpeningSavings(tx)) return;
      if (tx.type === 'INCOME' && !this.isExpenseCategoryIncome(tx)) {
        const amt = Number(tx.amount) || 0;
        if (amt > 0) {
          incomeTotal += amt;
          const isRev = !!tx.isUnderReview;
          if (isRev) incomeReviewCount++;
          const cat = (tx.categoryItem || '').trim();
          const label = (!cat || cat.toLowerCase() === 'uncategorized')
            ? (tx.description && tx.description.toLowerCase() !== 'uncategorized' ? tx.description : 'Other Income')
            : cat;
          if (!incomeMap[label]) {
            incomeMap[label] = { actual: 0, reviewCount: 0 };
          }
          incomeMap[label].actual += amt;
          if (isRev) incomeMap[label].reviewCount++;
        }
      }
    });

    const summaries: CategoryGroupSummary[] = this.service.categoryGroups().map((grp) => {
      let groupActual = 0;
      let groupReviewCount = 0;

      const items = grp.items.map((item) => {
        const actual = actualsMap[item.name] || 0;
        const reviewCount = reviewsMap[item.name] || 0;
        groupActual += actual;
        groupReviewCount += reviewCount;

        return {
          id: item.id,
          name: item.name,
          planned: 0,
          actual,
          remaining: 0,
          percentage: 0,
          defaultOwner: item.defaultOwner,
          reviewCount
        };
      });

      return {
        id: grp.id,
        name: grp.name,
        icon: grp.icon || '📁',
        plannedTotal: 0,
        actualTotal: groupActual,
        remainingTotal: 0,
        reviewCount: groupReviewCount,
        items
      };
    });

    // If there are other custom categories not in predefined groups, add an Other Categories group
    const otherEntries = Object.entries(otherCategoriesMap);
    if (otherEntries.length > 0) {
      let otherTotal = 0;
      let otherReviewTotal = 0;
      const otherItems = otherEntries.map(([name, data], idx) => {
        otherTotal += data.actual;
        otherReviewTotal += data.reviewCount;
        return {
          id: 'other-cat-' + idx,
          name,
          planned: 0,
          actual: data.actual,
          remaining: 0,
          percentage: 0,
          reviewCount: data.reviewCount
        };
      });
      summaries.push({
        id: 'grp-other',
        name: 'Other Categories',
        icon: '🏷️',
        plannedTotal: 0,
        actualTotal: otherTotal,
        remainingTotal: 0,
        reviewCount: otherReviewTotal,
        items: otherItems
      });
    }

    // If there are uncategorized transactions, add Uncategorized Group
    if (uncategorizedTotal > 0) {
      summaries.push({
        id: 'grp-uncategorized',
        name: 'Uncategorized',
        icon: '❓',
        plannedTotal: 0,
        actualTotal: uncategorizedTotal,
        remainingTotal: 0,
        reviewCount: uncategorizedReviewCount,
        items: [
          {
            id: 'item-uncategorized',
            name: 'Uncategorized',
            planned: 0,
            actual: uncategorizedTotal,
            remaining: 0,
            percentage: 0,
            reviewCount: uncategorizedReviewCount
          }
        ]
      });
    }

    // If there are income transactions, prepend Income & Inflows group
    if (incomeTotal > 0) {
      const incomeItems = Object.entries(incomeMap).map(([name, data], idx) => ({
        id: 'inc-item-' + idx,
        name,
        planned: 0,
        actual: data.actual,
        remaining: 0,
        percentage: 0,
        reviewCount: data.reviewCount
      }));
      summaries.unshift({
        id: 'grp-income',
        name: 'Income & Inflows',
        icon: '💵',
        plannedTotal: 0,
        actualTotal: incomeTotal,
        remainingTotal: 0,
        reviewCount: incomeReviewCount,
        items: incomeItems
      });
    }

    return summaries;
  });

  public activeGroupSummaries = computed<CategoryGroupSummary[]>(() => {
    const q = this.searchQuery().toLowerCase().trim();
    const active = this.groupSummaries().filter((grp) => grp.actualTotal > 0);

    if (!q) return active;

    const result: CategoryGroupSummary[] = [];
    for (const grp of active) {
      const groupMatches = grp.name.toLowerCase().includes(q);

      const matchingItems = grp.items.filter((item) => {
        if (item.actual <= 0) return false;
        if (groupMatches) return true;
        if (item.name.toLowerCase().includes(q)) return true;

        const txs = this.getItemTransactions(grp.id, item.name);
        return txs.some(
          (tx) =>
            (tx.description || '').toLowerCase().includes(q) ||
            (tx.note || '').toLowerCase().includes(q) ||
            (tx.bank || '').toLowerCase().includes(q) ||
            (tx.paidBy || '').toLowerCase().includes(q) ||
            (tx.merchant || '').toLowerCase().includes(q) ||
            String(tx.amount).includes(q)
        );
      });

      if (matchingItems.length > 0) {
        const groupActual = matchingItems.reduce((sum, it) => sum + it.actual, 0);
        const groupReviewCount = matchingItems.reduce((sum, it) => sum + (it.reviewCount || 0), 0);

        result.push({
          ...grp,
          actualTotal: groupActual,
          reviewCount: groupReviewCount,
          items: matchingItems
        });
      }
    }

    return result;
  });

  public budgetTotals = computed(() => {
    const month = this.selectedMonth();
    let totalIncomeActual = 0;
    let totalExpenseActual = 0;

    const isSavingsCategory = (tx: Transaction) => {
      const grp = (tx.categoryGroup || '').toLowerCase();
      const item = (tx.categoryItem || '').toLowerCase();
      return grp.includes('saving') || item.includes('saving');
    };

    this.service.transactions().filter((tx) => this.service.isTransactionInMonth(tx, month)).forEach((tx) => {
      const amt = Number(tx.amount) || 0;
      if (amt <= 0) return;
      if (tx.isCashTransfer || tx.type === 'TRANSFER' || this.isOpeningSavings(tx)) return;

      if (tx.type === 'INCOME') {
        if (this.isExpenseCategoryIncome(tx)) {
          if (!isSavingsCategory(tx)) {
            totalExpenseActual -= amt;
          }
        } else {
          totalIncomeActual += amt;
        }
      } else if (tx.type === 'EXPENSE') {
        if (tx.isReimbursable && tx.reimbursementStatus === 'REIMBURSED') return;
        if (isSavingsCategory(tx)) return;
        totalExpenseActual += amt;
      }
    });

    const netRemaining = totalIncomeActual - totalExpenseActual;

    return {
      totalIncomePlanned: 0,
      totalIncomeActual,
      totalExpensePlanned: 0,
      totalExpenseActual,
      netRemaining,
      plannedRemaining: 0
    };
  });

  public formatIncomePercentage(amount: number): string {
    const totalIncome = this.budgetTotals().totalIncomeActual;
    if (!totalIncome || totalIncome <= 0 || !amount || amount <= 0) return '0%';
    const pct = (amount / totalIncome) * 100;
    if (pct < 0.1) return '<0.1%';
    if (pct < 10) return `${pct.toFixed(1)}%`;
    return `${Math.round(pct)}%`;
  }

  public spendByPerson = computed(() => {
    const month = this.selectedMonth();
    const p1 = this.service.personOne().name;
    const p2 = this.service.personTwo().name;
    let p1Spend = 0;
    let p2Spend = 0;

    const isSavingsCategory = (tx: Transaction) => {
      const grp = (tx.categoryGroup || '').toLowerCase();
      const item = (tx.categoryItem || '').toLowerCase();
      return grp.includes('saving') || item.includes('saving');
    };

    this.service.transactions().filter((tx) => 
      this.service.isTransactionInMonth(tx, month) && 
      !tx.isCashTransfer && 
      (tx.type === 'EXPENSE' || this.isExpenseCategoryIncome(tx)) && 
      !isSavingsCategory(tx) &&
      (this.service.edIncludeInSplit() || !this.service.isEveryDollarTransaction(tx))
    ).forEach((tx) => {
      if (tx.isReimbursable && tx.reimbursementStatus === 'REIMBURSED') return;
      const signedAmt = tx.type === 'INCOME' ? -(Number(tx.amount) || 0) : (Number(tx.amount) || 0);
      if (tx.paidBy === p1) p1Spend += signedAmt;
      else if (tx.paidBy === p2) p2Spend += signedAmt;
    });

    const total = p1Spend + p2Spend;
    return {
      p1Name: p1,
      p1Spend,
      p1Pct: total > 0 ? Math.round((p1Spend / total) * 100) : 50,
      p2Name: p2,
      p2Spend,
      p2Pct: total > 0 ? Math.round((p2Spend / total) * 100) : 50,
      total
    };
  });

  // Person-Level Savings & Cumulative Fund Balance (Pure Actuals)
  public personSavingsBreakdown = computed(() => {
    const p1 = this.service.personOne().name;
    const p2 = this.service.personTwo().name;
    const currentMonth = this.selectedMonth();
    const allTxs = this.service.transactions();

    const isSavingsCategory = (tx: Transaction) => {
      const grp = tx.categoryGroup?.toLowerCase() || '';
      const item = tx.categoryItem?.toLowerCase() || '';
      return grp.includes('saving') || item.includes('saving') || this.isOpeningSavings(tx);
    };

    const addOpeningSavingsToPrior = (tx: Transaction, amt: number) => {
      if (tx.splitType === 'SELF') {
        if (tx.paidBy === p1) p1PriorSavings += amt;
        else if (tx.paidBy === p2) p2PriorSavings += amt;
        else {
          p1PriorSavings += amt / 2;
          p2PriorSavings += amt / 2;
        }
      } else if (tx.splitType === 'OTHER') {
        if (tx.paidBy === p1) p2PriorSavings += amt;
        else if (tx.paidBy === p2) p1PriorSavings += amt;
        else {
          p1PriorSavings += amt / 2;
          p2PriorSavings += amt / 2;
        }
      } else if (tx.splitMode === 'EXACT' && tx.customSplitAmounts) {
        p1PriorSavings += Number(tx.customSplitAmounts[p1]) || 0;
        p2PriorSavings += Number(tx.customSplitAmounts[p2]) || 0;
      } else {
        const pct = tx.splitPercentage != null ? tx.splitPercentage : 50;
        if (tx.paidBy === p1) {
          const p1s = parseFloat(((amt * pct) / 100).toFixed(2));
          p1PriorSavings += p1s;
          p2PriorSavings += parseFloat((amt - p1s).toFixed(2));
        } else if (tx.paidBy === p2) {
          const p2s = parseFloat(((amt * pct) / 100).toFixed(2));
          p2PriorSavings += p2s;
          p1PriorSavings += parseFloat((amt - p2s).toFixed(2));
        } else {
          p1PriorSavings += amt / 2;
          p2PriorSavings += amt / 2;
        }
      }
    };

    // 1. Current Month Actuals
    const monthTxs = allTxs.filter((tx) => this.service.isTransactionInMonth(tx, currentMonth));
    let p1IncomeMonth = 0;
    let p2IncomeMonth = 0;
    let p1SpentShareMonth = 0;
    let p2SpentShareMonth = 0;
    let p1PriorSavings = 0;
    let p2PriorSavings = 0;

    monthTxs.forEach((tx) => {
      const amt = Number(tx.amount) || 0;
      if (amt <= 0) return;

      if (this.isOpeningSavings(tx)) {
        addOpeningSavingsToPrior(tx, amt);
        return;
      }

      if (tx.isCashTransfer || tx.type === 'TRANSFER') return;

      if (!this.service.edIncludeInSplit() && this.service.isEveryDollarTransaction(tx)) {
        return; // Exclude EveryDollar transactions from split & personal savings calculations
      }

      if (tx.type === 'INCOME') {
        if (tx.splitType === 'SELF') {
          if (tx.paidBy === p1) p1IncomeMonth += amt;
          else if (tx.paidBy === p2) p2IncomeMonth += amt;
          else {
            p1IncomeMonth += amt / 2;
            p2IncomeMonth += amt / 2;
          }
        } else if (tx.splitType === 'OTHER') {
          if (tx.paidBy === p1) p2IncomeMonth += amt;
          else if (tx.paidBy === p2) p1IncomeMonth += amt;
          else {
            p1IncomeMonth += amt / 2;
            p2IncomeMonth += amt / 2;
          }
        } else {
          // SPLIT
          if (tx.splitMode === 'EXACT' && tx.customSplitAmounts) {
            p1IncomeMonth += Number(tx.customSplitAmounts[p1]) || 0;
            p2IncomeMonth += Number(tx.customSplitAmounts[p2]) || 0;
          } else {
            const pct = tx.splitPercentage != null ? tx.splitPercentage : 50;
            if (tx.paidBy === p1) {
              const p1s = parseFloat(((amt * pct) / 100).toFixed(2));
              p1IncomeMonth += p1s;
              p2IncomeMonth += parseFloat((amt - p1s).toFixed(2));
            } else if (tx.paidBy === p2) {
              const p2s = parseFloat(((amt * pct) / 100).toFixed(2));
              p2IncomeMonth += p2s;
              p1IncomeMonth += parseFloat((amt - p2s).toFixed(2));
            } else {
              p1IncomeMonth += amt / 2;
              p2IncomeMonth += amt / 2;
            }
          }
        }
      } else if (tx.type === 'EXPENSE' && !tx.isCashTransfer && !isSavingsCategory(tx)) {
        if (tx.splitType === 'SELF') {
          if (tx.paidBy === p1) p1SpentShareMonth += amt;
          else p2SpentShareMonth += amt;
        } else if (tx.splitType === 'OTHER') {
          if (tx.paidBy === p1) p2SpentShareMonth += amt;
          else p1SpentShareMonth += amt;
        } else {
          // SPLIT
          if (tx.splitMode === 'EXACT' && tx.customSplitAmounts) {
            p1SpentShareMonth += Number(tx.customSplitAmounts[p1]) || 0;
            p2SpentShareMonth += Number(tx.customSplitAmounts[p2]) || 0;
          } else {
            const pct = tx.splitPercentage != null ? tx.splitPercentage : 50;
            if (tx.paidBy === p1) {
              const p1s = parseFloat(((amt * pct) / 100).toFixed(2));
              p1SpentShareMonth += p1s;
              p2SpentShareMonth += parseFloat((amt - p1s).toFixed(2));
            } else {
              const p2s = parseFloat(((amt * pct) / 100).toFixed(2));
              p2SpentShareMonth += p2s;
              p1SpentShareMonth += parseFloat((amt - p2s).toFixed(2));
            }
          }
        }
      }
    });

    const settlement = this.service.monthSettlement();
    let p1ThisMonthSettlementAdj = 0;
    let p2ThisMonthSettlementAdj = 0;
    if (settlement.thisMonthNetOwed > 0) {
      if (settlement.thisMonthCreditor === p1) {
        p1ThisMonthSettlementAdj = settlement.thisMonthNetOwed;
        p2ThisMonthSettlementAdj = -settlement.thisMonthNetOwed;
      } else if (settlement.thisMonthCreditor === p2) {
        p1ThisMonthSettlementAdj = -settlement.thisMonthNetOwed;
        p2ThisMonthSettlementAdj = settlement.thisMonthNetOwed;
      }
    }

    let p1CarryoverSettlementAdj = 0;
    let p2CarryoverSettlementAdj = 0;
    if (settlement.carryoverAmount > 0) {
      if (settlement.carryoverCreditor === p1) {
        p1CarryoverSettlementAdj = settlement.carryoverAmount;
        p2CarryoverSettlementAdj = -settlement.carryoverAmount;
      } else if (settlement.carryoverCreditor === p2) {
        p1CarryoverSettlementAdj = -settlement.carryoverAmount;
        p2CarryoverSettlementAdj = settlement.carryoverAmount;
      }
    }

    let p1TotalSettlementAdj = 0;
    let p2TotalSettlementAdj = 0;
    if (!settlement.isSettled) {
      if (settlement.creditorName === p1) {
        p1TotalSettlementAdj = settlement.netOwedAmount;
        p2TotalSettlementAdj = -settlement.netOwedAmount;
      } else if (settlement.creditorName === p2) {
        p1TotalSettlementAdj = -settlement.netOwedAmount;
        p2TotalSettlementAdj = settlement.netOwedAmount;
      }
    }

    const p1MonthSaved = p1IncomeMonth - p1SpentShareMonth + p1ThisMonthSettlementAdj;
    const p2MonthSaved = p2IncomeMonth - p2SpentShareMonth + p2ThisMonthSettlementAdj;

    // 2. Cumulative Prior Savings (from all months prior to currentMonth)
    const priorTxs = allTxs.filter((tx) => {
      const m = tx.type === 'INCOME' && tx.incomeMonth ? tx.incomeMonth : (tx.date ? tx.date.slice(0, 7) : '');
      if (!m || m >= currentMonth) return false;
      if (this.isOpeningSavings(tx)) return true;
      if (!this.service.edIncludeInSplit() && this.service.isEveryDollarTransaction(tx)) return false;
      return true;
    });
    priorTxs.forEach((tx) => {
      const amt = Number(tx.amount) || 0;
      if (amt <= 0) return;

      if (this.isOpeningSavings(tx)) {
        addOpeningSavingsToPrior(tx, amt);
        return;
      }

      if (tx.type === 'TRANSFER') return;

      if (!this.service.edIncludeInSplit() && this.service.isEveryDollarTransaction(tx)) {
        return; // Exclude EveryDollar transactions from prior savings
      }

      if (tx.type === 'INCOME') {
        if (tx.splitType === 'SELF') {
          if (tx.paidBy === p1) p1PriorSavings += amt;
          else if (tx.paidBy === p2) p2PriorSavings += amt;
          else {
            p1PriorSavings += amt / 2;
            p2PriorSavings += amt / 2;
          }
        } else if (tx.splitType === 'OTHER') {
          if (tx.paidBy === p1) p2PriorSavings += amt;
          else if (tx.paidBy === p2) p1PriorSavings += amt;
          else {
            p1PriorSavings += amt / 2;
            p2PriorSavings += amt / 2;
          }
        } else {
          // SPLIT
          if (tx.splitMode === 'EXACT' && tx.customSplitAmounts) {
            p1PriorSavings += Number(tx.customSplitAmounts[p1]) || 0;
            p2PriorSavings += Number(tx.customSplitAmounts[p2]) || 0;
          } else {
            const pct = tx.splitPercentage != null ? tx.splitPercentage : 50;
            if (tx.paidBy === p1) {
              const p1s = parseFloat(((amt * pct) / 100).toFixed(2));
              p1PriorSavings += p1s;
              p2PriorSavings += parseFloat((amt - p1s).toFixed(2));
            } else if (tx.paidBy === p2) {
              const p2s = parseFloat(((amt * pct) / 100).toFixed(2));
              p2PriorSavings += p2s;
              p1PriorSavings += parseFloat((amt - p2s).toFixed(2));
            } else {
              p1PriorSavings += amt / 2;
              p2PriorSavings += amt / 2;
            }
          }
        }
      } else if (tx.isCashTransfer) {
        // Direct cash transfer
        if (tx.paidBy === p1 && tx.transferTo === p2) {
          p1PriorSavings -= amt;
          p2PriorSavings += amt;
        } else if (tx.paidBy === p2 && tx.transferTo === p1) {
          p2PriorSavings -= amt;
          p1PriorSavings += amt;
        }
      } else if (tx.type === 'EXPENSE' && !isSavingsCategory(tx)) {
        if (tx.splitType === 'SELF') {
          if (tx.paidBy === p1) p1PriorSavings -= amt;
          else p2PriorSavings -= amt;
        } else if (tx.splitType === 'OTHER') {
          if (tx.paidBy === p1) p2PriorSavings -= amt;
          else p1PriorSavings -= amt;
        } else {
          // SPLIT
          const pct = tx.splitPercentage != null ? tx.splitPercentage : 50;
          if (tx.paidBy === p1) {
            const p1s = parseFloat(((amt * pct) / 100).toFixed(2));
            p1PriorSavings -= p1s;
            p2PriorSavings -= parseFloat((amt - p1s).toFixed(2));
          } else {
            const p2s = parseFloat(((amt * pct) / 100).toFixed(2));
            p2PriorSavings -= p2s;
            p1PriorSavings -= parseFloat((amt - p2s).toFixed(2));
          }
        }
      }
    });

    p1PriorSavings += p1CarryoverSettlementAdj;
    p2PriorSavings += p2CarryoverSettlementAdj;

    const p1TotalCumulative = p1PriorSavings + p1MonthSaved;
    const p2TotalCumulative = p2PriorSavings + p2MonthSaved;

    return {
      p1: {
        name: p1,
        income: p1IncomeMonth,
        spentShare: p1SpentShareMonth,
        monthSaved: p1MonthSaved,
        priorSavings: p1PriorSavings,
        totalCumulative: p1TotalCumulative,
        thisMonthSettlementAdj: p1ThisMonthSettlementAdj,
        carryoverSettlementAdj: p1CarryoverSettlementAdj,
        totalSettlementAdj: p1TotalSettlementAdj,
        settlementAdj: p1ThisMonthSettlementAdj
      },
      p2: {
        name: p2,
        income: p2IncomeMonth,
        spentShare: p2SpentShareMonth,
        monthSaved: p2MonthSaved,
        priorSavings: p2PriorSavings,
        totalCumulative: p2TotalCumulative,
        thisMonthSettlementAdj: p2ThisMonthSettlementAdj,
        carryoverSettlementAdj: p2CarryoverSettlementAdj,
        totalSettlementAdj: p2TotalSettlementAdj,
        settlementAdj: p2ThisMonthSettlementAdj
      },
      totalSavingsMonth: p1MonthSaved + p2MonthSaved,
      totalSavingsCumulative: p1TotalCumulative + p2TotalCumulative
    };
  });

  // Category Expense & Savings Distribution Analytics
  public categoryBreakdown = computed(() => {
    const totalIncome = this.budgetTotals().totalIncomeActual;
    const netRemaining = this.budgetTotals().netRemaining;

    const summaries = this.groupSummaries().filter(
      (g) => g.actualTotal > 0 &&
             g.id !== 'grp-income' && 
             !g.name.toLowerCase().includes('income') &&
             g.id !== 'grp-savings' && 
             !g.name.toLowerCase().includes('saving')
    );
    const totalSpent = summaries.reduce((sum, g) => sum + g.actualTotal, 0);

    const colors = ['#00e5ff', '#8b5cf6', '#f59e0b', '#ec4899', '#3b82f6', '#6366f1', '#14b8a6', '#e11d48', '#84cc16'];

    const items = summaries.map((g, idx) => {
      const pct = totalSpent > 0 ? Math.round((g.actualTotal / totalSpent) * 100) : 0;
      const barPct = totalIncome > 0 ? (g.actualTotal / totalIncome) * 100 : pct;
      const incomePct = this.formatIncomePercentage(g.actualTotal);
      return {
        name: g.name,
        icon: g.icon,
        actual: g.actualTotal,
        planned: g.plannedTotal,
        pct,
        barPct,
        incomePct,
        color: colors[idx % colors.length],
        isSavings: false
      };
    });

    // Add Savings / Remaining as the balance of income if income exists and remaining is positive
    if (totalIncome > 0 && netRemaining > 0) {
      const savingsPct = totalSpent > 0 ? Math.round((netRemaining / totalSpent) * 100) : 100;
      const savingsBarPct = (netRemaining / totalIncome) * 100;
      items.push({
        name: 'Savings (Remaining)',
        icon: '🏦',
        actual: netRemaining,
        planned: 0,
        pct: savingsPct,
        barPct: savingsBarPct,
        incomePct: this.formatIncomePercentage(netRemaining),
        color: '#10b981', // Emerald green
        isSavings: true
      });
    }

    return items.sort((a, b) => b.actual - a.actual);
  });

  // 6-Month Historical Spending Trend
  public recentMonthlyTrends = computed(() => {
    const current = this.selectedMonth();
    const [currY, currM] = current.split('-').map(Number);
    const trends = [];

    for (let i = 5; i >= 0; i--) {
      const d = new Date(currY, currM - 1 - i, 1);
      const mStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      
      let income = 0;
      let expense = 0;

      this.service.transactions().filter((t) => t.date.startsWith(mStr)).forEach((t) => {
        const isInc = (t.categoryGroup || '').toLowerCase().includes('income') || (t.categoryItem || '').toLowerCase().includes('salary');
        const amt = Number(t.amount) || 0;
        if (isInc) income += amt;
        else expense += amt;
      });

      trends.push({
        monthStr: mStr,
        label: this.service.formatMonth(mStr),
        income,
        expense
      });
    }

    return trends;
  });

  public updateItemPlanned(itemId: string, val: string | number): void {
    if (typeof val === 'string') {
      let cleaned = val.trim();
      if (cleaned.includes('.') && cleaned.includes(',')) {
        if (cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')) {
          cleaned = cleaned.replace(/\./g, '').replace(',', '.');
        } else {
          cleaned = cleaned.replace(/,/g, '');
        }
      } else if (cleaned.includes(',')) {
        cleaned = cleaned.replace(',', '.');
      }
      const num = parseFloat(cleaned) || 0;
      this.service.updateBudgetPlanned(this.selectedMonth(), itemId, num);
    } else {
      this.service.updateBudgetPlanned(this.selectedMonth(), itemId, Number(val) || 0);
    }
  }
}
