import { Controller, Get, Query } from '@nestjs/common';
import type { ApArSide } from '@prisma/client';
import { LedgerService } from './ledger.service';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser, type AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { HistoryRangeDto } from '../../common/dto/history-range.dto';
import { GoldApArHistoryDto } from './dto/gold-apar.dto';
import { CohQueryDto } from './dto/coh-query.dto';
import { WealthHistoryQueryDto } from './dto/wealth-history.dto';

/**
 * Read-only accounting views (TOR §3.7, §8, §9). Every figure is derived from
 * the ledgers on request, so these endpoints have no write path at all.
 */
@ApiTags('ledger')
@ApiBearerAuth('bearer')
@Controller('ledger')
export class LedgerController {
  constructor(private readonly ledger: LedgerService) {}

  @Roles('ADMIN', 'MANAGER', 'WAREHOUSE', 'FINANCIAL_CONTROLLER')
  @Get('wac')
  wac() {
    return this.ledger.wac();
  }

  /**
   * ສະຫຼຸບຂໍ້ມູນ Dashboard ແບບຄົບວົງຈອນ ຕາມວັນທີ (as_of, ຄ່າເລີ່ມຕົ້ນ = ມື້ນີ້)
   * ພ້ອມແຍກສິດຕາມ Role (VALUER ຖືກລັອກເປັນມື້ນີ້ເທົ່ານັ້ນ).
   */
  @Get('dashboard')
  dashboard(@Query() query: CohQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.ledger.dashboardSummary(query.as_of ?? query.asOf, user);
  }

  @Roles('ADMIN', 'MANAGER', 'FINANCIAL_CONTROLLER')
  // COH ເປັນຍອດຢູ່ເວລາໜຶ່ງ: filter ເປັນວັນທີດຽວ (as_of) ບໍ່ແມ່ນຊ່ວງວັນທີ.
  @Get('coh')
  coh(@Query() query: CohQueryDto) {
    return this.ledger.coh(query.as_of ?? query.asOf);
  }

  @Roles('ADMIN', 'MANAGER')
  /** ຕາຕະລາງປະຫວັດຍອດຄຳລາຍວັນ (ແບ່ງໜ້າ 30 ມື້/ໜ້າ, ກອງຕາມຊ່ວງວັນທີໄດ້). */
  @Get('wealth/history')
  wealthHistory(@Query() query: WealthHistoryQueryDto) {
    return this.ledger.wealthHistory(query);
  }

  @Roles('ADMIN', 'MANAGER')
  @Get('wealth')
  wealth(@Query() query: CohQueryDto) {
    return this.ledger.wealth(query.as_of ?? query.asOf);
  }

  @Roles('ADMIN', 'MANAGER', 'FINANCIAL_CONTROLLER')
  @Get('ap-ar/cash')
  cashApAr() {
    return this.ledger.cashApAr();
  }

  @Roles('ADMIN', 'MANAGER', 'FINANCIAL_CONTROLLER')
  @Get('ap-ar/cash/history')
  cashApArHistory(@Query() query: HistoryRangeDto, @CurrentUser() user: AuthenticatedUser) {
    return this.ledger.cashApArHistory(query, user);
  }

  @Roles('ADMIN', 'MANAGER', 'FINANCIAL_CONTROLLER', 'WAREHOUSE')
  @Get('ap-ar/gold')
  goldApAr(@Query('as_of') asOf?: string, @Query('side') side?: ApArSide) {
    return this.ledger.goldApArSummary(asOf, side);
  }

  @Roles('ADMIN', 'MANAGER', 'FINANCIAL_CONTROLLER', 'WAREHOUSE')
  @Get('ap-ar/gold/partners')
  goldApArByPartner(@Query('as_of') asOf?: string, @Query('side') side?: ApArSide) {
    return this.ledger.goldApArByPartner(asOf, side);
  }

  @Roles('ADMIN', 'MANAGER', 'FINANCIAL_CONTROLLER', 'WAREHOUSE')
  @Get('ap-ar/gold/history')
  goldApArHistory(@Query() query: GoldApArHistoryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.ledger.goldApArHistory(query, user);
  }
}
