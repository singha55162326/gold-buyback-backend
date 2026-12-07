import { Transform } from 'class-transformer';
import { IsInt, IsOptional, Matches, Max, Min } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { BlankIsAbsent } from '../../../common/dto/history-range.dto';

const BlankIsAbsentNumber = () =>
  Transform(({ value }) =>
    value === undefined || value === null || (typeof value === 'string' && value.trim() === '')
      ? undefined
      : Number(value),
  );

export class WealthHistoryQueryDto {
  @ApiPropertyOptional({ example: '2026-10-01', description: 'ຈາກວັນທີ (YYYY-MM-DD)' })
  @IsOptional()
  @BlankIsAbsent()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from_date ຕ້ອງເປັນຮູບແບບ YYYY-MM-DD' })
  from_date?: string;

  @ApiPropertyOptional({ example: '2026-10-31', description: 'ຫາວັນທີ (YYYY-MM-DD)' })
  @IsOptional()
  @BlankIsAbsent()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to_date ຕ້ອງເປັນຮູບແບບ YYYY-MM-DD' })
  to_date?: string;

  @ApiPropertyOptional({ deprecated: true })
  @IsOptional()
  @BlankIsAbsent()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  fromDate?: string;

  @ApiPropertyOptional({ deprecated: true })
  @IsOptional()
  @BlankIsAbsent()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  toDate?: string;

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @BlankIsAbsentNumber()
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 200, default: 30 })
  @IsOptional()
  @BlankIsAbsentNumber()
  @IsInt()
  @Min(1)
  @Max(200)
  page_size?: number;

  @ApiPropertyOptional({ deprecated: true })
  @IsOptional()
  @BlankIsAbsentNumber()
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize?: number;

  @ApiPropertyOptional({ deprecated: true })
  @IsOptional()
  @BlankIsAbsentNumber()
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}
