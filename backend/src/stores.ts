import { Body, ConflictException, Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CheckoutType, Prisma } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsEnum, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { Audit, Roles, STORE_ROLES } from './common/http';
import { PrismaService } from './prisma.service';

const trimOrNull = ({ value }: { value: unknown }) => typeof value === 'string' ? (value.trim() || null) : value;
const trim = ({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value;

class StoreDto {
  @Transform(trim) @IsString() @MinLength(2, { message: 'Saisissez le nom du magasin.' }) @MaxLength(100)
  name!: string;

  /** Référence du magasin chez ASTEN (ID Cyrus), comparée en texte aux magasins autorisés du bon. */
  @IsOptional() @Transform(trimOrNull) @ValidateIf((_, value) => value !== null)
  @Matches(/^[A-Za-z0-9_-]{1,20}$/, { message: 'Code ASTEN : 1 à 20 caractères (lettres, chiffres, - ou _).' })
  code?: string | null;

  @IsOptional() @Transform(trimOrNull) @ValidateIf((_, value) => value !== null) @IsString() @MaxLength(80)
  city?: string | null;

  /** ASTEN : le magasin brûle les bons en caisse ASTEN ; OTHER : brûlage dans l’application. */
  @IsOptional() @IsEnum(CheckoutType, { message: "Type de caisse : ASTEN ou OTHER." })
  checkoutType?: CheckoutType;
}

class UpdateStoreDto {
  @IsOptional() @Transform(trim) @IsString() @MinLength(2) @MaxLength(100)
  name?: string;

  @IsOptional() @Transform(trimOrNull) @ValidateIf((_, value) => value !== null)
  @Matches(/^[A-Za-z0-9_-]{1,20}$/, { message: 'Code ASTEN : 1 à 20 caractères (lettres, chiffres, - ou _).' })
  code?: string | null;

  @IsOptional() @Transform(trimOrNull) @ValidateIf((_, value) => value !== null) @IsString() @MaxLength(80)
  city?: string | null;

  /** ASTEN : le magasin brûle les bons en caisse ASTEN ; OTHER : brûlage dans l’application. */
  @IsOptional() @IsEnum(CheckoutType, { message: "Type de caisse : ASTEN ou OTHER." })
  checkoutType?: CheckoutType;
}

async function unique<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ConflictException('Un magasin porte déjà ce nom ou ce code ASTEN.');
    }
    throw error;
  }
}

/** Magasins équipés de l'application (magasins sans caisse ASTEN). */
@ApiTags('Magasins')
@Controller('stores')
export class StoresController {
  constructor(private readonly db: PrismaService) {}

  /** Liste (filtres des superviseurs, formulaires des comptes). */
  @Get()
  @Roles('SUPERVISOR')
  async list() {
    const stores = await this.db.store.findMany({
      orderBy: [{ active: 'desc' }, { name: 'asc' }],
      include: { _count: { select: { users: true } } },
    });
    return stores;
  }

  @Post()
  @Roles('ADMIN')
  @Audit('store.create', 'Store')
  create(@Body() dto: StoreDto) {
    return unique(() => this.db.store.create({ data: { name: dto.name, code: dto.code ?? null, city: dto.city ?? null, checkoutType: dto.checkoutType ?? 'OTHER' } }));
  }

  @Patch(':id')
  @Roles('ADMIN')
  @Audit('store.update', 'Store')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateStoreDto) {
    return unique(() => this.db.store.update({ where: { id }, data: dto }));
  }

  @Post(':id/activate')
  @HttpCode(200)
  @Roles('ADMIN')
  @Audit('store.activate', 'Store')
  activate(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.store.update({ where: { id }, data: { active: true } });
  }

  /** Les hôtesses d'un magasin désactivé ne peuvent plus se connecter (leurs sessions sont fermées). */
  @Post(':id/deactivate')
  @HttpCode(200)
  @Roles('ADMIN')
  @Audit('store.deactivate', 'Store')
  async deactivate(@Param('id', ParseUUIDPipe) id: string) {
    const store = await this.db.store.update({ where: { id }, data: { active: false } });
    await this.db.session.deleteMany({ where: { user: { storeId: id, role: { in: [...STORE_ROLES] } } } });
    return store;
  }
}

@Module({ controllers: [StoresController] })
export class StoresModule {}
