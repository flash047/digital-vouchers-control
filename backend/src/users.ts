import { BadRequestException, Body, Controller, Get, Module, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma, Role } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsBoolean, IsEmail, IsEnum, IsOptional, IsString, IsUUID, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { publicUser } from './auth';
import { Audit, AuthUser, CurrentUser, Page, PageQuery, paging, Roles, storeBound } from './common/http';
import { hashPassword, temporaryPassword } from './common/password';
import { PrismaService } from './prisma.service';

const trim = ({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value;
const emptyToNull = ({ value }: { value: unknown }) => value === '' ? null : value;

class CreateUserDto {
  @Transform(({ value }) => typeof value === 'string' ? value.trim().toLowerCase() : value)
  @IsEmail({}, { message: 'Adresse e-mail invalide.' }) @MaxLength(254)
  email!: string;

  @Transform(trim) @IsString() @MinLength(2, { message: 'Nom complet requis.' }) @MaxLength(120)
  fullName!: string;

  @IsEnum(Role, { message: 'Rôle invalide.' })
  role!: Role;

  @IsOptional() @Transform(emptyToNull) @ValidateIf((_, value) => value !== null) @IsUUID('4', { message: 'Magasin invalide.' })
  storeId?: string | null;
}

class UpdateUserDto {
  @IsOptional() @Transform(trim) @IsString() @MinLength(2) @MaxLength(120)
  fullName?: string;

  @IsOptional() @IsEnum(Role)
  role?: Role;

  @IsOptional() @IsBoolean()
  active?: boolean;

  @IsOptional() @Transform(emptyToNull) @ValidateIf((_, value) => value !== null) @IsUUID('4', { message: 'Magasin invalide.' })
  storeId?: string | null;
}

class UserQuery extends PageQuery {
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  @IsOptional() @IsEnum(Role) role?: Role;
  @IsOptional() @IsUUID() storeId?: string;
}

@ApiTags('Utilisateurs')
@Controller('users')
@Roles('ADMIN')
export class UsersController {
  constructor(private readonly db: PrismaService) {}

  @Get()
  async list(@Query() query: UserQuery): Promise<Page<ReturnType<typeof publicUser>>> {
    const where: Prisma.UserWhereInput = {
      role: query.role,
      storeId: query.storeId,
      ...(query.q ? {
        OR: [{ email: { contains: query.q, mode: 'insensitive' } }, { fullName: { contains: query.q, mode: 'insensitive' } }],
      } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.user.findMany({ where, orderBy: { fullName: 'asc' }, include: { store: true }, ...paging(query) }),
      this.db.user.count({ where }),
    ]);
    return { items: rows.map(publicUser), total, page: query.page, pageSize: query.pageSize };
  }

  /** Une hôtesse ou un RAF est toujours rattaché à un magasin actif ; un superviseur sans magasin voit tout le parc. */
  private async checkStore(role: Role, storeId: string | null | undefined) {
    if (storeBound(role) && !storeId) throw new BadRequestException(role === 'RAF' ? 'Un RAF doit être rattaché à un magasin.' : 'Une hôtesse doit être rattachée à un magasin.');
    if (storeId) {
      const store = await this.db.store.findUnique({ where: { id: storeId } });
      if (!store) throw new BadRequestException('Magasin introuvable.');
      if (!store.active) throw new BadRequestException('Ce magasin est désactivé.');
    }
  }

  /** Le mot de passe temporaire n'est affiché qu'une fois ; l'utilisateur devra le changer. */
  @Post()
  @Audit('user.create', 'User')
  async create(@Body() dto: CreateUserDto) {
    await this.checkStore(dto.role, dto.storeId);
    const password = temporaryPassword();
    const user = await this.db.user.create({
      data: { ...dto, storeId: dto.storeId ?? null, passwordHash: await hashPassword(password), mustChangePassword: true },
      include: { store: true },
    });
    return { ...publicUser(user), temporaryPassword: password };
  }

  @Patch(':id')
  @Audit('user.update', 'User')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateUserDto, @CurrentUser() me: AuthUser) {
    if (id === me.id && (dto.active === false || (dto.role && dto.role !== 'ADMIN'))) {
      throw new BadRequestException('Vous ne pouvez pas désactiver votre propre compte ni retirer votre rôle administrateur.');
    }
    const before = await this.db.user.findUniqueOrThrow({ where: { id } });
    if (before.role === 'ADMIN' && (dto.active === false || (dto.role && dto.role !== 'ADMIN'))) {
      const admins = await this.db.user.count({ where: { role: 'ADMIN', active: true } });
      if (admins <= 1) throw new BadRequestException('Au moins un administrateur actif doit rester.');
    }
    const role = dto.role ?? before.role;
    const storeId = dto.storeId !== undefined ? dto.storeId : before.storeId;
    if (dto.role !== undefined || dto.storeId !== undefined) await this.checkStore(role, storeId);
    const user = await this.db.user.update({ where: { id }, data: dto, include: { store: true } });
    // Changement de rôle, de magasin ou désactivation : les sessions ouvertes sont fermées.
    if (dto.active === false || (dto.role && dto.role !== before.role) || (dto.storeId !== undefined && dto.storeId !== before.storeId)) {
      await this.db.session.deleteMany({ where: { userId: id } });
    }
    return publicUser(user);
  }

  @Post(':id/reset-password')
  @Audit('user.password.reset', 'User')
  async resetPassword(@Param('id', ParseUUIDPipe) id: string) {
    const password = temporaryPassword();
    const user = await this.db.user.update({
      where: { id },
      data: { passwordHash: await hashPassword(password), mustChangePassword: true, failedLogins: 0, lockedUntil: null },
      include: { store: true },
    });
    await this.db.session.deleteMany({ where: { userId: id } });
    return { ...publicUser(user), temporaryPassword: password };
  }

  @Post(':id/unlock')
  @Audit('user.unlock', 'User')
  async unlock(@Param('id', ParseUUIDPipe) id: string) {
    return publicUser(await this.db.user.update({ where: { id }, data: { failedLogins: 0, lockedUntil: null }, include: { store: true } }));
  }
}

@Module({ controllers: [UsersController] })
export class UsersModule {}
