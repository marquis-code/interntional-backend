import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  ServiceUnavailableException,
  HttpException,
  HttpStatus,
  Logger,
  Inject,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'crypto';
import { Types } from 'mongoose';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { UsersService } from '../users/users.service';
import { EmailService } from '../utils/email.service';
import { UniverseService } from '../universe/universe.service';
import { RegisterDto, LoginDto, SetupPasswordDto } from './auth.dto';


const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 30 * 1000;
const OTP_RATE_WINDOW_MS = 10 * 60 * 1000;
const OTP_MAX_PER_WINDOW = 5;
const TRUSTED_DEVICE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private usersService: UsersService,
    private jwtService: JwtService,
    private emailService: EmailService,
    private universeService: UniverseService,
    @Inject(CACHE_MANAGER) private cacheManager: Cache,
  ) {}

  private normalizeEmail(email: string): string {
    return (email || '').toLowerCase().trim();
  }

  private assertValidEmail(email: string): void {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new BadRequestException('Please enter a valid email address.');
    }
  }

  private hashDeviceToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private buildAuthResponse(user: any) {
    const payload = {
      sub: user._id,
      email: user.email,
      role: user.role,
      department: user.department,
      permissions: user.permissions || [],
    };

    return {
      access_token: this.jwtService.sign(payload),
      user: {
        id: user._id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        role: user.role,
        department: user.department,
        permissions: user.permissions,
      },
    };
  }

  /**
   * A remembered device gets an opaque 30-day bearer token. Only its SHA-256
   * hash is stored, so a database leak cannot be replayed as a login.
   */
  private async issueTrustedDevice(user: any) {
    const token = randomBytes(32).toString('hex');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + TRUSTED_DEVICE_TTL_MS);

    await this.usersService.addTrustedDevice(user._id.toString(), {
      tokenHash: this.hashDeviceToken(token),
      label: 'Member device',
      createdAt: now,
      lastUsedAt: now,
      expiresAt,
    });

    return {
      deviceToken: token,
      deviceExpiresAt: expiresAt.toISOString(),
    };
  }

  private async validateTrustedDevice(user: any, token: string): Promise<boolean> {
    if (!token || typeof token !== 'string') return false;
    const tokenHash = this.hashDeviceToken(token);
    const valid = await this.usersService.hasValidTrustedDevice(
      user._id.toString(),
      tokenHash,
    );
    if (!valid) return false;

    await this.usersService.touchTrustedDevice(user._id.toString(), tokenHash);
    return true;
  }

  async revokeTrustedDevice(token: string) {
    if (!token) return { success: true };
    await this.usersService.removeTrustedDevice(this.hashDeviceToken(token));
    return { success: true };
  }

  /**
   * Prevent a single address from burning through the email provider's quota
   * and give the user a clear 429 instead of a fake "sent" response.
   */
  private async assertOtpSendAllowed(email: string): Promise<void> {
    const lastSentAt = await this.cacheManager.get<number>(`otp_last_sent_${email}`);
    if (lastSentAt) {
      const elapsed = Date.now() - lastSentAt;
      if (elapsed < OTP_RESEND_COOLDOWN_MS) {
        const retryIn = Math.ceil((OTP_RESEND_COOLDOWN_MS - elapsed) / 1000);
        throw new HttpException(
          `Please wait ${retryIn}s before requesting another verification code.`,
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    const count = (await this.cacheManager.get<number>(`otp_send_count_${email}`)) || 0;
    if (count >= OTP_MAX_PER_WINDOW) {
      throw new HttpException(
        'Too many verification codes requested for this email. Please try again in 10 minutes.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    await this.cacheManager.set(`otp_send_count_${email}`, count + 1, OTP_RATE_WINDOW_MS);
  }

  private async markOtpSent(email: string): Promise<void> {
    await this.cacheManager.set(`otp_last_sent_${email}`, Date.now(), OTP_RESEND_COOLDOWN_MS);
  }

  private otpDeliveryFailure(kind: string, error: unknown): ServiceUnavailableException {
    const message = error instanceof Error ? error.message : String(error || '');
    const quotaHit = /quota|rate.?limit|too many|429/i.test(message);
    this.logger.error(
      `Failed to deliver ${kind}: ${message}`,
      error instanceof Error ? error.stack : undefined,
    );

    return new ServiceUnavailableException(
      quotaHit
        ? `We couldn't send the ${kind} because our email service has reached its sending limit. Please try again later or contact support@medlabconvo.com.`
        : `We couldn't send the ${kind} right now. Please try again in a moment or contact support@medlabconvo.com.`,
    );
  }

  async register(registerDto: RegisterDto) {
    const email = this.normalizeEmail(registerDto.email);
    this.assertValidEmail(email);

    const existingUser = await this.usersService.findByEmail(email);
    if (existingUser) {
      throw new BadRequestException('User with this email already exists');
    }

    const source: 'intern' | 'universe' =
      registerDto.source ||
      (registerDto.universityId || registerDto.programmeId ? 'universe' : 'intern');
    const isUniverseRegistration =
      source === 'universe' || Boolean(registerDto.universityId || registerDto.programmeId);

    let universityId: Types.ObjectId | undefined;
    let programmeId: Types.ObjectId | undefined;

    // A Universe application is only valid when the university and programme
    // both exist *and* the programme belongs to that university.
    if (isUniverseRegistration) {
      if (!registerDto.universityId || !registerDto.programmeId) {
        throw new BadRequestException('Please select both your university and programme.');
      }

      const university = await this.universeService.findActiveUniversity(registerDto.universityId);
      if (!university) {
        throw new BadRequestException(
          'The selected university is invalid or no longer available. Please choose another.',
        );
      }

      const programme = await this.universeService.findActiveProgramme(registerDto.programmeId);
      if (!programme) {
        throw new BadRequestException(
          'The selected programme is invalid or no longer available. Please choose another.',
        );
      }

      const appliesToAll = (programme as any).appliesToAllUniversities === true;
      if (!appliesToAll && programme.universityId?.toString() !== university._id.toString()) {
        throw new BadRequestException(
          'The selected programme does not belong to the selected university. Please choose them again.',
        );
      }

      universityId = university._id;
      programmeId = programme._id;
    }

    const allowedDocumentTypes: Record<'universe' | 'intern', string[]> = {
      universe: [
        'STUDENT_ID',
        'SCHOOL_FEES_RECEIPT',
        'COURSE_REGISTRATION_FORM',
        'ADMISSION_LETTER',
        'OTHER',
      ],
      intern: [
        'INTERNSHIP_POSTING_LETTER',
        'PROVISIONAL_LICENSE',
        'DEGREE_ATTESTATION',
        'HOSPITAL_ID',
        'OTHER_PROFESSIONAL',
      ],
    };
    const providedDocumentType = (registerDto.verificationDocumentType || '').trim();
    // Older deployed clients did not send a document type yet. Accept them with
    // an "Other" label instead of blocking the application; the admin can still
    // review the uploaded file manually. New clients send the real type.
    const verificationDocumentType =
      providedDocumentType || (source === 'universe' ? 'OTHER' : 'OTHER_PROFESSIONAL');

    if (providedDocumentType && !allowedDocumentTypes[source].includes(providedDocumentType)) {
      throw new BadRequestException('Please select a valid verification document type.');
    }

    let passwordHash: string | undefined;
    if (registerDto.password) {
      const salt = await bcrypt.genSalt();
      passwordHash = await bcrypt.hash(registerDto.password, salt);
    }

    const user = await this.usersService.create({
      firstName: registerDto.firstName,
      lastName: registerDto.lastName,
      email,
      passwordHash,
      verificationFileUrl: registerDto.verificationFileUrl,
      verificationDocumentType: verificationDocumentType || undefined,
      country: registerDto.country,
      phoneNumber: registerDto.phoneNumber,
      professionalBackground: registerDto.professionalBackground,
      department: registerDto.professionalBackground as any, // Mapped so it shows up correctly in Admin Dashboard
      universityId,
      programmeId,
    });

    // Both platforms verify the applicant before any subscription payment.
    // The plan is chosen after approval from the Subscription page.
    await this.emailService.sendApplicationReceivedEmail(user.email, user.firstName, source);

    return {
      message: 'Registration successful. Account is pending approval.',
      authorization_url: undefined,
    };
  }

  async setupPassword(setupDto: SetupPasswordDto) {
    const user = await this.usersService.findBySetupToken(setupDto.token);
    if (!user) {
      throw new BadRequestException('Invalid or expired setup token.');
    }

    const salt = await bcrypt.genSalt();
    const passwordHash = await bcrypt.hash(setupDto.password, salt);

    await this.usersService.updatePasswordAndActivate(user._id.toString(), passwordHash);

    return { message: 'Password set successfully. You can now login.' };
  }

  async login(loginDto: LoginDto) {
    const normalizedEmail = loginDto.email.toLowerCase().trim();
    const user = await this.usersService.findByEmail(normalizedEmail);
    if (!user || !user.passwordHash) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const isMatch = await bcrypt.compare(loginDto.password, user.passwordHash);
    if (!isMatch) {
      throw new UnauthorizedException('Invalid credentials');
    }

    if (user.status !== 'APPROVED') {
      throw new UnauthorizedException('Account is pending approval or rejected.');
    }

    if (loginDto.deviceToken) {
      const trusted = await this.validateTrustedDevice(user, loginDto.deviceToken);
      if (trusted) {
        await this.usersService.trackLogin(user._id.toString());
        return {
          ...this.buildAuthResponse(user),
          trustedDevice: true,
        };
      }
    }

    const isTestUser = normalizedEmail.startsWith('test_') && normalizedEmail.endsWith('@convo.com');
    if (!isTestUser) {
      await this.assertOtpSendAllowed(normalizedEmail);
    }

    // Generate 6-digit OTP code and store in cache for 10 minutes
    const otp = isTestUser ? '123456' : Math.floor(100000 + Math.random() * 900000).toString();
    await this.cacheManager.set(`login_otp_${normalizedEmail}`, otp, OTP_TTL_MS);
    await this.cacheManager.del(`login_otp_attempts_${normalizedEmail}`);

    // Send OTP email. Unlike notifications, this must not fail silently.
    if (!isTestUser) {
      try {
        await this.emailService.sendLoginOtpEmail(
          normalizedEmail,
          user.firstName,
          otp,
          loginDto.source || 'intern',
        );
        await this.markOtpSent(normalizedEmail);
        await this.cacheManager.del(`login_otp_attempts_${normalizedEmail}`);
      } catch (error) {
        await this.cacheManager.del(`login_otp_${normalizedEmail}`);
        throw this.otpDeliveryFailure('verification code', error);
      }
    }

    return {
      requireOtp: true,
      message: 'A 6-digit verification code has been sent to your email.',
      email: normalizedEmail,
      expiresIn: OTP_TTL_MS / 1000,
    };
  }

  async verifyLoginOtp(email: string, otp: string, rememberDevice = false) {
    const normalizedEmail = this.normalizeEmail(email);
    const otpKey = `login_otp_${normalizedEmail}`;
    const attemptsKey = `login_otp_attempts_${normalizedEmail}`;
    const attempts = (await this.cacheManager.get<number>(attemptsKey)) || 0;

    if (attempts >= 5) {
      await this.cacheManager.del(otpKey);
      throw new BadRequestException(
        'Too many incorrect attempts. Please request a new verification code.',
      );
    }

    const cachedOtp = await this.cacheManager.get<string>(otpKey);
    if (!cachedOtp || cachedOtp !== (otp || '').trim()) {
      await this.cacheManager.set(attemptsKey, attempts + 1, OTP_TTL_MS);
      throw new BadRequestException('Invalid or expired verification code. Please try again or request a new code.');
    }

    await this.cacheManager.del(otpKey);
    await this.cacheManager.del(attemptsKey);

    const user = await this.usersService.findByEmail(normalizedEmail);
    if (!user) throw new UnauthorizedException('User not found.');

    // Track login
    await this.usersService.trackLogin(user._id.toString());

    const remembered = rememberDevice ? await this.issueTrustedDevice(user) : null;

    return {
      ...this.buildAuthResponse(user),
      ...(remembered || {}),
    };
  }

  async resendLoginOtp(email: string, source: 'intern' | 'universe' = 'intern') {
    const normalizedEmail = this.normalizeEmail(email);
    this.assertValidEmail(normalizedEmail);

    const user = await this.usersService.findByEmail(normalizedEmail);
    if (!user) {
      throw new BadRequestException('User not found.');
    }

    if (user.status !== 'APPROVED') {
      throw new UnauthorizedException('Account is pending approval or rejected.');
    }

    await this.assertOtpSendAllowed(normalizedEmail);

    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    await this.cacheManager.set(`login_otp_${normalizedEmail}`, otp, OTP_TTL_MS);

    try {
      await this.emailService.sendLoginOtpEmail(normalizedEmail, user.firstName, otp, source);
      await this.markOtpSent(normalizedEmail);
      await this.cacheManager.del(`login_otp_attempts_${normalizedEmail}`);
    } catch (error) {
      await this.cacheManager.del(`login_otp_${normalizedEmail}`);
      throw this.otpDeliveryFailure('verification code', error);
    }

    return {
      success: true,
      message: 'A new 6-digit verification code has been sent to your email.',
      expiresIn: OTP_TTL_MS / 1000,
    };
  }

  async getProfile(userId: string) {
    const user = await this.usersService.findByIdWithSubscription(userId);
    if (!user) throw new UnauthorizedException('User not found');
    return user;
  }

  async sendOtp(email: string, firstName: string, source: 'intern' | 'universe' = 'intern') {
    const normalizedEmail = this.normalizeEmail(email);
    this.assertValidEmail(normalizedEmail);

    const existingUser = await this.usersService.findByEmail(normalizedEmail);
    if (existingUser) {
      throw new BadRequestException('User with this email already exists');
    }

    await this.assertOtpSendAllowed(normalizedEmail);

    const otp = Math.floor(1000 + Math.random() * 9000).toString();
    await this.cacheManager.set(`otp_${normalizedEmail}`, otp, OTP_TTL_MS);
    await this.cacheManager.del(`otp_attempts_${normalizedEmail}`);

    try {
      await this.emailService.sendOtpEmail(
        normalizedEmail,
        firstName?.trim() || 'there',
        otp,
        source,
      );
      await this.markOtpSent(normalizedEmail);
    } catch (error) {
      // The code was never delivered, so it must not remain verifiable.
      await this.cacheManager.del(`otp_${normalizedEmail}`);
      throw this.otpDeliveryFailure('verification code', error);
    }

    return {
      message: 'OTP sent to email.',
      email: normalizedEmail,
      expiresIn: OTP_TTL_MS / 1000,
    };
  }

  async verifyOtp(email: string, otp: string) {
    const normalizedEmail = this.normalizeEmail(email);
    const code = (otp || '').trim();
    const otpKey = `otp_${normalizedEmail}`;
    const attemptsKey = `otp_attempts_${normalizedEmail}`;
    const attempts = (await this.cacheManager.get<number>(attemptsKey)) || 0;

    if (attempts >= 5) {
      await this.cacheManager.del(otpKey);
      throw new BadRequestException(
        'Too many incorrect attempts. Please request a new verification code.',
      );
    }

    const cachedOtp = await this.cacheManager.get<string>(otpKey);
    if (cachedOtp && cachedOtp === code) {
      await this.cacheManager.del(attemptsKey);
      // Don't delete immediately, let it expire so they can resubmit registration form using the same verified email if registration fails
      return { success: true, emailVerified: true };
    }

    await this.cacheManager.set(attemptsKey, attempts + 1, OTP_TTL_MS);
    throw new BadRequestException('Invalid or expired OTP. Please request a new code.');
  }

  async forgotPassword(email: string, source: 'intern' | 'universe' = 'intern') {
    const normalizedEmail = this.normalizeEmail(email);
    const user = await this.usersService.findByEmail(normalizedEmail);
    if (!user) {
      // Don't throw an error to prevent email enumeration, just return a success message
      return { message: 'If that email exists, a reset link has been sent.' };
    }

    const token = require('crypto').randomBytes(32).toString('hex');
    const expires = new Date();
    expires.setHours(expires.getHours() + 1); // 1 hour expiry

    await this.usersService.setResetPasswordToken(normalizedEmail, token, expires);
    await this.emailService.sendPasswordResetEmail(user.email, user.firstName, token, source);

    return { message: 'If that email exists, a reset link has been sent.' };
  }

  async resetPassword(resetDto: { token: string; password: string }) {
    const user = await this.usersService.findByResetToken(resetDto.token);
    if (!user) {
      throw new BadRequestException('Invalid or expired reset token.');
    }

    const salt = await bcrypt.genSalt();
    const passwordHash = await bcrypt.hash(resetDto.password, salt);

    await this.usersService.resetPassword(user._id.toString(), passwordHash);

    return { message: 'Password has been successfully reset. You can now log in.' };
  }

  // ─── ADMIN-SPECIFIC AUTH ─────────────────────────────────────────────────

  private readonly ALLOWED_ADMIN_EMAILS = [
    'interntional@medlabconvo.com',
    'universe@medlabconvo.com',
    'marquis@medlabconvo.com',
    'oluwamuyiwa@medlabconvo.com',
    'test_moderator@medlabconvo.com',
    'zekerisuleiman6@gmail.com',
    'andyetinosa05@gmail.com',
    'oge.ibe55@gmail.com',
    'folamide334@gmail.com',
    'miracle@medlabconvo.com',
    'oyindamola@medlabconvo.com',
    'ezeagumichael290307@gmail.com',
    'gospelaiuagelemon@gmail.com',
    'ojekaraphael6@gmail.com',
  ];

  private readonly ADMIN_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MODERATOR', 'DEPARTMENT_HEAD'];

  /** Step 1: Validate email+password, enforce admin role, then send OTP */
  async adminLoginStep1(email: string, password: string) {
    const normalizedEmail = email.toLowerCase().trim();

    const user = await this.usersService.findByEmail(normalizedEmail);
    if (!user || !user.passwordHash) {
      throw new UnauthorizedException('Invalid credentials.');
    }

    const isAuthorized =
      this.ALLOWED_ADMIN_EMAILS.includes(normalizedEmail) ||
      this.ADMIN_ROLES.includes(user.role);

    if (!isAuthorized) {
      throw new UnauthorizedException('Access denied. This email is not authorised for admin access.');
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      throw new UnauthorizedException('Invalid credentials.');
    }

    if (user.status !== 'APPROVED') {
      throw new UnauthorizedException('Account is not approved.');
    }

    if (!this.ADMIN_ROLES.includes(user.role)) {
      throw new UnauthorizedException('Access denied. Insufficient privileges.');
    }

    const isTestAdmin = normalizedEmail === 'test_moderator@medlabconvo.com';
    if (!isTestAdmin) {
      await this.assertOtpSendAllowed(normalizedEmail);
    }

    // Generate 6-digit OTP and cache it for 10 minutes
    const otp = isTestAdmin ? '123456' : Math.floor(100000 + Math.random() * 900000).toString();
    await this.cacheManager.set(`admin_otp_${normalizedEmail}`, otp, OTP_TTL_MS);
    await this.cacheManager.del(`admin_otp_attempts_${normalizedEmail}`);

    if (!isTestAdmin) {
      try {
        await this.emailService.sendAdminLoginOtpEmail(normalizedEmail, user.firstName, otp);
        await this.markOtpSent(normalizedEmail);
        await this.cacheManager.del(`admin_otp_attempts_${normalizedEmail}`);
      } catch (error) {
        await this.cacheManager.del(`admin_otp_${normalizedEmail}`);
        throw this.otpDeliveryFailure('admin verification code', error);
      }
    }

    return {
      message: 'OTP sent to your email. Please verify to continue.',
      email: normalizedEmail,
      expiresIn: OTP_TTL_MS / 1000,
    };
  }

  /** Step 2: Verify admin OTP, issue JWT */
  async adminVerifyOtp(email: string, otp: string) {
    const normalizedEmail = this.normalizeEmail(email);
    const otpKey = `admin_otp_${normalizedEmail}`;
    const attemptsKey = `admin_otp_attempts_${normalizedEmail}`;
    const attempts = (await this.cacheManager.get<number>(attemptsKey)) || 0;

    if (attempts >= 5) {
      await this.cacheManager.del(otpKey);
      throw new BadRequestException('Too many incorrect attempts. Please request a new OTP.');
    }

    const cachedOtp = await this.cacheManager.get<string>(otpKey);
    if (!cachedOtp || cachedOtp !== (otp || '').trim()) {
      await this.cacheManager.set(attemptsKey, attempts + 1, OTP_TTL_MS);
      throw new BadRequestException('Invalid or expired OTP.');
    }

    await this.cacheManager.del(otpKey);
    await this.cacheManager.del(attemptsKey);

    const user = await this.usersService.findByEmail(normalizedEmail);
    if (!user) throw new UnauthorizedException('User not found.');

    await this.usersService.trackLogin(user._id.toString());

    const payload = {
      sub: user._id,
      email: user.email,
      role: user.role,
      department: user.department,
      permissions: user.permissions || [],
    };

    return {
      access_token: this.jwtService.sign(payload),
      user: {
        id: user._id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        role: user.role,
        department: user.department,
        permissions: user.permissions,
        adminPlatform: user.adminPlatform,
      },
    };
  }

  /** Resend admin OTP without needing password again */
  async adminResendOtp(email: string) {
    const normalizedEmail = email.toLowerCase().trim();

    const user = await this.usersService.findByEmail(normalizedEmail);
    if (!user) {
      throw new UnauthorizedException('User not found.');
    }

    const isAuthorized =
      this.ALLOWED_ADMIN_EMAILS.includes(normalizedEmail) ||
      this.ADMIN_ROLES.includes(user.role);

    if (!isAuthorized) {
      throw new UnauthorizedException('Access denied.');
    }

    if (!this.ADMIN_ROLES.includes(user.role)) {
      throw new UnauthorizedException('Access denied. Insufficient privileges.');
    }

    const isTestAdmin = normalizedEmail === 'test_moderator@medlabconvo.com';
    if (!isTestAdmin) {
      await this.assertOtpSendAllowed(normalizedEmail);
    }

    // Generate 6-digit OTP and cache it for 10 minutes
    const otp = isTestAdmin ? '123456' : Math.floor(100000 + Math.random() * 900000).toString();
    await this.cacheManager.set(`admin_otp_${normalizedEmail}`, otp, OTP_TTL_MS);
    await this.cacheManager.del(`admin_otp_attempts_${normalizedEmail}`);

    if (!isTestAdmin) {
      try {
        await this.emailService.sendAdminLoginOtpEmail(normalizedEmail, user.firstName, otp);
        await this.markOtpSent(normalizedEmail);
        await this.cacheManager.del(`admin_otp_attempts_${normalizedEmail}`);
      } catch (error) {
        await this.cacheManager.del(`admin_otp_${normalizedEmail}`);
        throw this.otpDeliveryFailure('admin verification code', error);
      }
    }

    return { message: 'A new OTP has been sent to your email.', expiresIn: OTP_TTL_MS / 1000 };
  }

  /** Admin forgot password — sends reset link to admin email */
  async adminForgotPassword(email: string) {
    const normalizedEmail = email.toLowerCase().trim();

    const user = await this.usersService.findByEmail(normalizedEmail);
    const isAuthorized =
      this.ALLOWED_ADMIN_EMAILS.includes(normalizedEmail) ||
      (user && this.ADMIN_ROLES.includes(user.role));

    if (!isAuthorized || !user) {
      // Silent return to prevent email enumeration
      return { message: 'If that email exists, a reset link has been sent.' };
    }

    const token = require('crypto').randomBytes(32).toString('hex');
    const expires = new Date();
    expires.setHours(expires.getHours() + 1);

    await this.usersService.setResetPasswordToken(normalizedEmail, token, expires);
    await this.emailService.sendAdminPasswordResetEmail(normalizedEmail, user.firstName, token);

    return { message: 'If that email exists, a reset link has been sent.' };
  }

  /** Admin reset password using token from email */
  async adminResetPassword(token: string, newPassword: string) {
    const user = await this.usersService.findByResetToken(token);
    if (!user) {
      throw new BadRequestException('Invalid or expired reset token.');
    }

    const salt = await bcrypt.genSalt();
    const passwordHash = await bcrypt.hash(newPassword, salt);

    await this.usersService.resetPassword(user._id.toString(), passwordHash);

    return { message: 'Password reset successfully. You can now log in.' };
  }

  async acceptAdminInvite(token: string, body: { firstName: string, lastName: string, password: string }) {
    const invitation = await this.usersService.validateInvitation(token);
    const existingUser = await this.usersService.findByEmail(invitation.email);
    if (existingUser) {
      throw new BadRequestException('User with this email already exists');
    }

    const salt = await bcrypt.genSalt();
    const passwordHash = await bcrypt.hash(body.password, salt);
    const user = await this.usersService.create({
      email: invitation.email,
      firstName: body.firstName,
      lastName: body.lastName,
      passwordHash,
      role: invitation.role,
      permissions: invitation.permissions,
      adminPlatform: invitation.adminPlatform,
      department: invitation.department,
      status: 'APPROVED',
      isEmailVerified: true
    } as any);

    await this.usersService.consumeInvitation(token);

    const jwtPayload = {
      sub: user._id.toString(),
      email: user.email,
      role: user.role,
      permissions: user.permissions || [],
      adminPlatform: user.adminPlatform,
    };

    return {
      access_token: this.jwtService.sign(jwtPayload),
      user: {
        id: user._id.toString(),
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: user.role,
        permissions: user.permissions,
        adminPlatform: user.adminPlatform,
      },
    };
  }
}
