import { z } from "alepha";
import { $notification } from "alepha/api/notifications";

export class UserNotifications {
  /**
   * The second-factor code, for realms that verify by email rather than with
   * an authenticator app.
   */
  public readonly mfaCode = $notification({
    category: "security",
    description:
      "Email sent during sign-in with a one-time code, when the realm uses email as a second authentication factor.",
    critical: true,
    sensitive: true,
    email: {
      subject: "Your sign-in code",
      body: (it) => `
			<h1>Your sign-in code</h1>
			<p>Use the code below to finish signing in:</p>
			<p style="margin: 30px 0; text-align: center;">
				<span class="alepha-email-code" style="font-size: 32px; font-weight: bold; letter-spacing: 8px; font-family: monospace; background-color: #f5f5f5; color: #18181b; padding: 16px 24px; border-radius: 8px; display: inline-block;">
					${it.code}
				</span>
			</p>
			<p>This code will expire in ${it.expiresInMinutes} minutes.</p>
			<p>If you did not just try to sign in, someone else knows your password. Change it as soon as you can.</p>
			<p>Best regards,<br>The Team</p>
		`,
    },
    translations: {
      fr: {
        email: {
          subject: "Votre code de connexion",
          body: (it) => `
				<h1>Votre code de connexion</h1>
				<p>Utilisez le code ci-dessous pour terminer votre connexion :</p>
				<p style="margin: 30px 0; text-align: center;">
					<span class="alepha-email-code" style="font-size: 32px; font-weight: bold; letter-spacing: 8px; font-family: monospace; background-color: #f5f5f5; color: #18181b; padding: 16px 24px; border-radius: 8px; display: inline-block;">
						${it.code}
					</span>
				</p>
				<p>Ce code expire dans ${it.expiresInMinutes} minutes.</p>
				<p>Si vous n'êtes pas à l'origine de cette connexion, quelqu'un connaît votre mot de passe. Changez-le dès que possible.</p>
			`,
        },
      },
      ar: {
        email: {
          subject: "رمز تسجيل الدخول الخاص بك",
          body: (it) => `
				<div dir="rtl" lang="ar">
				<h1>رمز تسجيل الدخول الخاص بك</h1>
				<p>استخدم الرمز أدناه لإكمال تسجيل الدخول:</p>
				<p style="margin: 30px 0; text-align: center;">
					<span class="alepha-email-code" style="font-size: 32px; font-weight: bold; letter-spacing: 8px; font-family: monospace; background-color: #f5f5f5; color: #18181b; padding: 16px 24px; border-radius: 8px; display: inline-block;" dir="ltr">
						${it.code}
					</span>
				</p>
				<p>تنتهي صلاحية هذا الرمز خلال ${it.expiresInMinutes} دقيقة.</p>
				<p>إذا لم تحاول تسجيل الدخول الآن، فإن شخصًا آخر يعرف كلمة المرور الخاصة بك. غيّرها في أقرب وقت ممكن.</p>
				</div>
			`,
        },
      },
      nl: {
        email: {
          subject: "Uw aanmeldcode",
          body: (it) => `
				<h1>Uw aanmeldcode</h1>
				<p>Gebruik de onderstaande code om het aanmelden te voltooien:</p>
				<p style="margin: 30px 0; text-align: center;">
					<span class="alepha-email-code" style="font-size: 32px; font-weight: bold; letter-spacing: 8px; font-family: monospace; background-color: #f5f5f5; color: #18181b; padding: 16px 24px; border-radius: 8px; display: inline-block;" dir="ltr">
						${it.code}
					</span>
				</p>
				<p>Deze code verloopt over ${it.expiresInMinutes} minuten.</p>
				<p>Probeerde u zich niet net aan te melden? Dan kent iemand anders uw wachtwoord. Wijzig het zo snel mogelijk.</p>
			`,
        },
      },
    },
    schema: z.object({
      email: z.string().meta({ format: "email" }),
      code: z.string(),
      expiresInMinutes: z.number(),
    }),
  });

  /**
   * The code of a sign-in by email code, for realms whose `signIn` lists
   * `"code"`. It also creates the account of an address that has none. The
   * code leads the subject, so a phone shows it without opening the mail.
   */
  public readonly signInCode = $notification({
    category: "security",
    description:
      "Email sent with a one-time code when someone signs in by email code; the first code also creates the account.",
    critical: true,
    sensitive: true,
    email: {
      subject: (it) =>
        it.appName
          ? `${it.code} is your ${it.appName} code`
          : `${it.code} is your sign-in code`,
      body: (it) => `
			<h1>Your sign-in code</h1>
			<p>Use the code below to sign in${it.appName ? ` to ${it.appName}` : ""}:</p>
			<p style="margin: 24px 0; text-align: left;">
				<span class="alepha-email-code" style="font-size: 32px; font-weight: bold; letter-spacing: 8px; font-family: monospace; background-color: #f5f5f5; color: #18181b; padding: 16px 24px; border-radius: 8px; display: inline-block;">
					${it.code}
				</span>
			</p>
			<p>This code will expire in ${it.expiresInMinutes} minutes.</p>
			<p>If you did not ask for it, you can ignore this email: nobody can sign in without the code.</p>
			<p>Best regards,<br>${it.appName ? `The ${it.appName} team` : "The team"}</p>
		`,
    },
    translations: {
      fr: {
        email: {
          subject: (it) =>
            it.appName
              ? `${it.code} est votre code ${it.appName}`
              : `${it.code} est votre code de connexion`,
          body: (it) => `
				<h1>Votre code de connexion</h1>
				<p>Utilisez le code ci-dessous pour vous connecter${it.appName ? ` à ${it.appName}` : ""} :</p>
				<p style="margin: 24px 0; text-align: left;">
					<span class="alepha-email-code" style="font-size: 32px; font-weight: bold; letter-spacing: 8px; font-family: monospace; background-color: #f5f5f5; color: #18181b; padding: 16px 24px; border-radius: 8px; display: inline-block;">
						${it.code}
					</span>
				</p>
				<p>Ce code expire dans ${it.expiresInMinutes} minutes.</p>
				<p>Si vous ne l'avez pas demandé, ignorez cet email : personne ne peut se connecter sans ce code.</p>
				<p>Cordialement,<br>${it.appName ? `L'équipe ${it.appName}` : "L'équipe"}</p>
			`,
        },
      },
      ar: {
        email: {
          subject: (it) =>
            it.appName
              ? `${it.code} هو رمز ${it.appName} الخاص بك`
              : `${it.code} هو رمز تسجيل الدخول الخاص بك`,
          body: (it) => `
				<div dir="rtl" lang="ar">
				<h1>رمز تسجيل الدخول الخاص بك</h1>
				<p>استخدم الرمز أدناه لتسجيل الدخول${it.appName ? ` إلى ${it.appName}` : ""}:</p>
				<p style="margin: 30px 0; text-align: right;">
					<span class="alepha-email-code" style="font-size: 32px; font-weight: bold; letter-spacing: 8px; font-family: monospace; background-color: #f5f5f5; color: #18181b; padding: 16px 24px; border-radius: 8px; display: inline-block;" dir="ltr">
						${it.code}
					</span>
				</p>
				<p>تنتهي صلاحية هذا الرمز خلال ${it.expiresInMinutes} دقيقة.</p>
				<p>إذا لم تطلبه، يمكنك تجاهل هذه الرسالة: لا يمكن لأحد تسجيل الدخول بدون الرمز.</p>
				<p>مع أطيب التحيات،<br>${it.appName ? `فريق ${it.appName}` : "الفريق"}</p>
				</div>
			`,
        },
      },
      nl: {
        email: {
          subject: (it) =>
            it.appName
              ? `${it.code} is uw ${it.appName}-code`
              : `${it.code} is uw aanmeldcode`,
          body: (it) => `
				<h1>Uw aanmeldcode</h1>
				<p>Gebruik de onderstaande code om u aan te melden${it.appName ? ` bij ${it.appName}` : ""}:</p>
				<p style="margin: 30px 0; text-align: left;">
					<span class="alepha-email-code" style="font-size: 32px; font-weight: bold; letter-spacing: 8px; font-family: monospace; background-color: #f5f5f5; color: #18181b; padding: 16px 24px; border-radius: 8px; display: inline-block;" dir="ltr">
						${it.code}
					</span>
				</p>
				<p>Deze code verloopt over ${it.expiresInMinutes} minuten.</p>
				<p>Heeft u hem niet aangevraagd? Dan kunt u deze e-mail negeren: niemand kan zich aanmelden zonder de code.</p>
				<p>Met vriendelijke groet,<br>${it.appName ? `Het ${it.appName}-team` : "Het team"}</p>
			`,
        },
      },
    },
    schema: z.object({
      email: z.string().meta({ format: "email" }),
      code: z.string(),
      expiresInMinutes: z.number(),
      appName: z.string().optional(),
    }),
  });

  /**
   * Sent instead of a sign-in code to an address that has no account on a
   * realm that would not create one: the person learns why no code came,
   * and only the owner of the mailbox learns it.
   */
  public readonly signInNoAccount = $notification({
    category: "security",
    description:
      "Email sent when someone asks for a sign-in code for an address that has no account, on a realm closed to new accounts.",
    critical: true,
    sensitive: true,
    email: {
      subject: (it) =>
        it.appName
          ? `No ${it.appName} account for this address`
          : "No account for this address",
      body: (it) => `
			<h1>No account for this address</h1>
			<p>Someone asked for a code to sign in${it.appName ? ` to ${it.appName}` : ""} with ${it.email}, but no account uses this address, and new accounts are not open.</p>
			<p>If it was you, sign in with the address of your account, or ask an administrator for an invitation.</p>
			<p>If it was not you, you can ignore this email.</p>
			<p>Best regards,<br>${it.appName ? `The ${it.appName} team` : "The team"}</p>
		`,
    },
    translations: {
      fr: {
        email: {
          subject: (it) =>
            it.appName
              ? `Aucun compte ${it.appName} pour cette adresse`
              : "Aucun compte pour cette adresse",
          body: (it) => `
				<h1>Aucun compte pour cette adresse</h1>
				<p>Quelqu'un a demandé un code pour se connecter${it.appName ? ` à ${it.appName}` : ""} avec ${it.email}, mais aucun compte n'utilise cette adresse, et la création de comptes n'est pas ouverte.</p>
				<p>Si c'était vous, connectez-vous avec l'adresse de votre compte, ou demandez une invitation à un administrateur.</p>
				<p>Si ce n'était pas vous, ignorez cet email.</p>
				<p>Cordialement,<br>${it.appName ? `L'équipe ${it.appName}` : "L'équipe"}</p>
			`,
        },
      },
      ar: {
        email: {
          subject: (it) =>
            it.appName
              ? `لا يوجد حساب ${it.appName} لهذا العنوان`
              : "لا يوجد حساب لهذا العنوان",
          body: (it) => `
				<div dir="rtl" lang="ar">
				<h1>لا يوجد حساب لهذا العنوان</h1>
				<p>طلب شخص ما رمزًا لتسجيل الدخول${it.appName ? ` إلى ${it.appName}` : ""} باستخدام <span dir="ltr">${it.email}</span>، لكن لا يوجد حساب يستخدم هذا العنوان، وإنشاء حسابات جديدة غير متاح.</p>
				<p>إذا كنت أنت، فسجّل الدخول بعنوان حسابك، أو اطلب دعوة من أحد المسؤولين.</p>
				<p>إذا لم تكن أنت، يمكنك تجاهل هذه الرسالة.</p>
				<p>مع أطيب التحيات،<br>${it.appName ? `فريق ${it.appName}` : "الفريق"}</p>
				</div>
			`,
        },
      },
      nl: {
        email: {
          subject: (it) =>
            it.appName
              ? `Geen ${it.appName}-account voor dit adres`
              : "Geen account voor dit adres",
          body: (it) => `
				<h1>Geen account voor dit adres</h1>
				<p>Iemand vroeg een code aan om zich${it.appName ? ` bij ${it.appName}` : ""} aan te melden met ${it.email}, maar geen enkel account gebruikt dit adres en er kunnen geen nieuwe accounts worden aangemaakt.</p>
				<p>Was u het? Meld u dan aan met het adres van uw account, of vraag een beheerder om een uitnodiging.</p>
				<p>Was u het niet? Dan kunt u deze e-mail negeren.</p>
				<p>Met vriendelijke groet,<br>${it.appName ? `Het ${it.appName}-team` : "Het team"}</p>
			`,
        },
      },
    },
    schema: z.object({
      email: z.string().meta({ format: "email" }),
      appName: z.string().optional(),
    }),
  });

  // Code-based notifications (preferred)
  public readonly passwordReset = $notification({
    category: "security",
    description:
      "Email sent to users with a verification code to reset their password.",
    critical: true,
    sensitive: true,
    email: {
      subject: "Reset your password",
      body: (it) => `
			<h1>Reset Your Password</h1>
			<p>Hi ${it.email},</p>
			<p>We received a request to reset your password. Use the code below to verify your identity:</p>
			<p style="margin: 30px 0; text-align: center;">
				<span class="alepha-email-code" style="font-size: 32px; font-weight: bold; letter-spacing: 8px; font-family: monospace; background-color: #f5f5f5; color: #18181b; padding: 16px 24px; border-radius: 8px; display: inline-block;">
					${it.code}
				</span>
			</p>
			<p>This code will expire in ${it.expiresInMinutes} minutes.</p>
			<p>If you didn't request a password reset, you can safely ignore this email. Your password will remain unchanged.</p>
			<p>Best regards,<br>The Team</p>
		`,
    },
    translations: {
      fr: {
        email: {
          subject: "Réinitialisez votre mot de passe",
          body: (it) => `
				<h1>Réinitialisez votre mot de passe</h1>
				<p>Bonjour,</p>
				<p>Nous avons reçu une demande de réinitialisation de votre mot de passe. Utilisez le code ci-dessous pour confirmer votre identité :</p>
				<p style="margin: 30px 0; text-align: center;">
					<span class="alepha-email-code" style="font-size: 32px; font-weight: bold; letter-spacing: 8px; font-family: monospace; background-color: #f5f5f5; color: #18181b; padding: 16px 24px; border-radius: 8px; display: inline-block;">
						${it.code}
					</span>
				</p>
				<p>Ce code expire dans ${it.expiresInMinutes} minutes.</p>
				<p>Si vous n'avez pas demandé de réinitialisation, vous pouvez ignorer cet e-mail : votre mot de passe restera inchangé.</p>
			`,
        },
      },
      ar: {
        email: {
          subject: "إعادة تعيين كلمة المرور",
          body: (it) => `
				<div dir="rtl" lang="ar">
				<h1>إعادة تعيين كلمة المرور</h1>
				<p>مرحبًا،</p>
				<p>تلقينا طلبًا لإعادة تعيين كلمة المرور الخاصة بك. استخدم الرمز أدناه للتحقق من هويتك:</p>
				<p style="margin: 30px 0; text-align: center;">
					<span class="alepha-email-code" style="font-size: 32px; font-weight: bold; letter-spacing: 8px; font-family: monospace; background-color: #f5f5f5; color: #18181b; padding: 16px 24px; border-radius: 8px; display: inline-block;" dir="ltr">
						${it.code}
					</span>
				</p>
				<p>تنتهي صلاحية هذا الرمز خلال ${it.expiresInMinutes} دقيقة.</p>
				<p>إذا لم تطلب إعادة تعيين كلمة المرور، يمكنك تجاهل هذه الرسالة: ستبقى كلمة المرور الخاصة بك دون تغيير.</p>
				</div>
			`,
        },
      },
      nl: {
        email: {
          subject: "Stel uw wachtwoord opnieuw in",
          body: (it) => `
				<h1>Stel uw wachtwoord opnieuw in</h1>
				<p>Hallo,</p>
				<p>We hebben een verzoek ontvangen om uw wachtwoord opnieuw in te stellen. Gebruik de onderstaande code om uw identiteit te bevestigen:</p>
				<p style="margin: 30px 0; text-align: center;">
					<span class="alepha-email-code" style="font-size: 32px; font-weight: bold; letter-spacing: 8px; font-family: monospace; background-color: #f5f5f5; color: #18181b; padding: 16px 24px; border-radius: 8px; display: inline-block;" dir="ltr">
						${it.code}
					</span>
				</p>
				<p>Deze code verloopt over ${it.expiresInMinutes} minuten.</p>
				<p>Heeft u dit niet aangevraagd? Dan kunt u deze e-mail negeren: uw wachtwoord blijft ongewijzigd.</p>
			`,
        },
      },
    },
    schema: z.object({
      email: z.string().meta({ format: "email" }),
      code: z.string(),
      expiresInMinutes: z.number(),
    }),
  });

  public readonly emailVerification = $notification({
    category: "security",
    description:
      "Email sent to users with a verification code to verify their email address.",
    critical: true,
    sensitive: true,
    email: {
      subject: "Verify your email address",
      body: (it) => `
			<h1>Verify Your Email Address</h1>
			<p>Hi ${it.email},</p>
			<p>Thanks for signing up! Use the code below to verify your email address:</p>
			<p style="margin: 30px 0; text-align: center;">
				<span class="alepha-email-code" style="font-size: 32px; font-weight: bold; letter-spacing: 8px; font-family: monospace; background-color: #f5f5f5; color: #18181b; padding: 16px 24px; border-radius: 8px; display: inline-block;">
					${it.code}
				</span>
			</p>
			<p>This code will expire in ${it.expiresInMinutes} minutes.</p>
			<p>If you did not create an account, please ignore this email.</p>
			<p>Best regards,<br>The Team</p>
		`,
    },
    translations: {
      fr: {
        email: {
          subject: "Vérifiez votre adresse e-mail",
          body: (it) => `
				<h1>Vérifiez votre adresse e-mail</h1>
				<p>Bonjour,</p>
				<p>Merci de votre inscription ! Utilisez le code ci-dessous pour vérifier votre adresse e-mail :</p>
				<p style="margin: 30px 0; text-align: center;">
					<span class="alepha-email-code" style="font-size: 32px; font-weight: bold; letter-spacing: 8px; font-family: monospace; background-color: #f5f5f5; color: #18181b; padding: 16px 24px; border-radius: 8px; display: inline-block;">
						${it.code}
					</span>
				</p>
				<p>Ce code expire dans ${it.expiresInMinutes} minutes.</p>
				<p>Si vous n'avez pas créé de compte, ignorez cet e-mail.</p>
			`,
        },
      },
      ar: {
        email: {
          subject: "تحقق من عنوان بريدك الإلكتروني",
          body: (it) => `
				<div dir="rtl" lang="ar">
				<h1>تحقق من عنوان بريدك الإلكتروني</h1>
				<p>مرحبًا،</p>
				<p>شكرًا لتسجيلك! استخدم الرمز أدناه للتحقق من عنوان بريدك الإلكتروني:</p>
				<p style="margin: 30px 0; text-align: center;">
					<span class="alepha-email-code" style="font-size: 32px; font-weight: bold; letter-spacing: 8px; font-family: monospace; background-color: #f5f5f5; color: #18181b; padding: 16px 24px; border-radius: 8px; display: inline-block;" dir="ltr">
						${it.code}
					</span>
				</p>
				<p>تنتهي صلاحية هذا الرمز خلال ${it.expiresInMinutes} دقيقة.</p>
				<p>إذا لم تنشئ حسابًا، يُرجى تجاهل هذه الرسالة.</p>
				</div>
			`,
        },
      },
      nl: {
        email: {
          subject: "Bevestig uw e-mailadres",
          body: (it) => `
				<h1>Bevestig uw e-mailadres</h1>
				<p>Hallo,</p>
				<p>Bedankt voor uw registratie! Gebruik de onderstaande code om uw e-mailadres te bevestigen:</p>
				<p style="margin: 30px 0; text-align: center;">
					<span class="alepha-email-code" style="font-size: 32px; font-weight: bold; letter-spacing: 8px; font-family: monospace; background-color: #f5f5f5; color: #18181b; padding: 16px 24px; border-radius: 8px; display: inline-block;" dir="ltr">
						${it.code}
					</span>
				</p>
				<p>Deze code verloopt over ${it.expiresInMinutes} minuten.</p>
				<p>Heeft u geen account aangemaakt? Negeer dan deze e-mail.</p>
			`,
        },
      },
    },
    schema: z.object({
      email: z.string().meta({ format: "email" }),
      code: z.string(),
      expiresInMinutes: z.number(),
    }),
  });

  /**
   * Sent to the address a stranger tried to register with.
   *
   * The registration endpoint answers a taken address exactly as it answers
   * a fresh one, so the attempt is invisible to whoever made it. This is the
   * out-of-band channel that tells the real owner it happened. It carries no
   * code, there is nothing for the recipient to act on beyond knowing.
   */
  public readonly registrationAttempt = $notification({
    category: "security",
    description:
      "Email sent to an existing user when someone attempts to register with their email address.",
    critical: true,
    sensitive: true,
    email: {
      subject: "Someone tried to sign up with your email address",
      body: (it) => `
			<h1>Someone Tried to Sign Up With Your Email</h1>
			<p>Hi ${it.email},</p>
			<p>We received a request to create a new account using this email address, but an account already exists for it. No new account was created and nothing about your account has changed.</p>
			<p>If this was you, you can simply sign in instead, or reset your password if you have forgotten it.</p>
			<p>If this was not you, no action is required. Someone may have mistyped their own address. If you receive these repeatedly, consider changing your password.</p>
			<p>Best regards,<br>The Team</p>
		`,
    },
    translations: {
      fr: {
        email: {
          subject: "Quelqu'un a tenté de s'inscrire avec votre adresse e-mail",
          body: (it) => `
				<h1>Tentative d'inscription avec votre adresse e-mail</h1>
				<p>Bonjour ${it.email},</p>
				<p>Nous avons reçu une demande de création de compte avec cette adresse e-mail, mais un compte existe déjà. Aucun nouveau compte n'a été créé et votre compte n'a pas été modifié.</p>
				<p>S'il s'agissait de vous, connectez-vous simplement, ou réinitialisez votre mot de passe si vous l'avez oublié.</p>
				<p>Si ce n'était pas vous, aucune action n'est nécessaire. Quelqu'un a peut-être mal saisi sa propre adresse. Si vous recevez ce message à répétition, envisagez de changer votre mot de passe.</p>
			`,
        },
      },
      ar: {
        email: {
          subject: "حاول شخص ما التسجيل باستخدام عنوان بريدك الإلكتروني",
          body: (it) => `
				<div dir="rtl" lang="ar">
				<h1>محاولة تسجيل باستخدام عنوان بريدك الإلكتروني</h1>
				<p>مرحبًا <span dir="ltr">${it.email}</span>،</p>
				<p>تلقينا طلبًا لإنشاء حساب جديد بهذا العنوان، لكن يوجد حساب له بالفعل. لم يُنشأ أي حساب جديد ولم يتغير شيء في حسابك.</p>
				<p>إذا كنت أنت، فما عليك سوى تسجيل الدخول، أو إعادة تعيين كلمة المرور إذا نسيتها.</p>
				<p>إذا لم تكن أنت، فلا حاجة لأي إجراء. ربما أخطأ شخص ما في كتابة عنوانه. إذا تلقيت هذه الرسالة مرارًا، ففكّر في تغيير كلمة المرور.</p>
				</div>
			`,
        },
      },
      nl: {
        email: {
          subject: "Iemand probeerde zich te registreren met uw e-mailadres",
          body: (it) => `
				<h1>Registratiepoging met uw e-mailadres</h1>
				<p>Hallo ${it.email},</p>
				<p>We hebben een verzoek ontvangen om een nieuw account aan te maken met dit e-mailadres, maar er bestaat al een account voor. Er is geen nieuw account aangemaakt en er is niets aan uw account veranderd.</p>
				<p>Was u het? Meld u dan gewoon aan, of stel uw wachtwoord opnieuw in als u het vergeten bent.</p>
				<p>Was u het niet? Dan hoeft u niets te doen. Misschien heeft iemand zijn eigen adres verkeerd getypt. Ontvangt u dit bericht herhaaldelijk, overweeg dan uw wachtwoord te wijzigen.</p>
			`,
        },
      },
    },
    schema: z.object({
      email: z.string().meta({ format: "email" }),
    }),
  });

  public readonly phoneVerification = $notification({
    category: "security",
    description:
      "SMS sent to users with a verification code to verify their phone number.",
    critical: true,
    sensitive: true,
    sms: {
      message: (it) =>
        `Your verification code is: ${it.code}. This code expires in ${it.expiresInMinutes} minutes.`,
    },
    translations: {
      fr: {
        sms: {
          message: (it) =>
            `Votre code de vérification est : ${it.code}. Ce code expire dans ${it.expiresInMinutes} minutes.`,
        },
      },
      ar: {
        sms: {
          message: (it) =>
            `رمز التحقق الخاص بك هو: ${it.code}. تنتهي صلاحية هذا الرمز خلال ${it.expiresInMinutes} دقيقة.`,
        },
      },
      nl: {
        sms: {
          message: (it) =>
            `Uw verificatiecode is: ${it.code}. Deze code verloopt over ${it.expiresInMinutes} minuten.`,
        },
      },
    },
    schema: z.object({
      phoneNumber: z.string(),
      code: z.string(),
      expiresInMinutes: z.number(),
    }),
  });

  public readonly accountLockout = $notification({
    category: "security",
    description:
      "Email sent to users when their account is temporarily locked due to too many failed login attempts.",
    critical: true,
    sensitive: true,
    email: {
      subject: "Account temporarily locked",
      body: (it) => `
				<h1>Account Temporarily Locked</h1>
				<p>Hi ${it.email},</p>
				<p>Your account has been temporarily locked due to too many failed login attempts.</p>
				<p>If this was you, please wait ${it.lockoutMinutes} minutes before trying again. If you've forgotten your password, you can reset it using the password reset feature.</p>
				<p>If this wasn't you, someone may be trying to access your account. We recommend changing your password as soon as possible.</p>
				<p>Best regards,<br>The Team</p>
			`,
    },
    translations: {
      fr: {
        email: {
          subject: "Compte temporairement verrouillé",
          body: (it) => `
					<h1>Compte temporairement verrouillé</h1>
					<p>Bonjour,</p>
					<p>Votre compte a été temporairement verrouillé suite à un trop grand nombre de tentatives de connexion échouées.</p>
					<p>Si c'était bien vous, patientez ${it.lockoutMinutes} minutes avant de réessayer. Mot de passe oublié ? Utilisez la réinitialisation de mot de passe.</p>
					<p>Si ce n'était pas vous, quelqu'un essaie peut-être d'accéder à votre compte. Nous vous recommandons de changer votre mot de passe au plus vite.</p>
				`,
        },
      },
      ar: {
        email: {
          subject: "الحساب مقفل مؤقتًا",
          body: (it) => `
				<div dir="rtl" lang="ar">
				<h1>الحساب مقفل مؤقتًا</h1>
				<p>مرحبًا،</p>
				<p>تم قفل حسابك مؤقتًا بسبب كثرة محاولات تسجيل الدخول الفاشلة.</p>
				<p>إذا كنت أنت، يُرجى الانتظار ${it.lockoutMinutes} دقيقة قبل المحاولة مرة أخرى. إذا نسيت كلمة المرور، يمكنك إعادة تعيينها.</p>
				<p>إذا لم تكن أنت، فقد يحاول شخص ما الوصول إلى حسابك. ننصحك بتغيير كلمة المرور في أقرب وقت ممكن.</p>
				</div>
			`,
        },
      },
      nl: {
        email: {
          subject: "Account tijdelijk geblokkeerd",
          body: (it) => `
				<h1>Account tijdelijk geblokkeerd</h1>
				<p>Hallo,</p>
				<p>Uw account is tijdelijk geblokkeerd na te veel mislukte aanmeldpogingen.</p>
				<p>Was u het? Wacht dan ${it.lockoutMinutes} minuten voordat u het opnieuw probeert. Wachtwoord vergeten? Stel het dan opnieuw in.</p>
				<p>Was u het niet? Dan probeert iemand mogelijk toegang te krijgen tot uw account. We raden u aan uw wachtwoord zo snel mogelijk te wijzigen.</p>
			`,
        },
      },
    },
    schema: z.object({
      email: z.string().meta({ format: "email" }),
      lockoutMinutes: z.number(),
    }),
  });

  public readonly passkeyChanged = $notification({
    category: "security",
    description:
      "Email sent to users when a passkey is added to or removed from their account.",
    critical: true,
    sensitive: true,
    email: {
      subject: (it) =>
        it.change === "added"
          ? "A passkey was added to your account"
          : "A passkey was removed from your account",
      body: (it) => `
				<h1>${it.change === "added" ? "Passkey Added" : "Passkey Removed"}</h1>
				<p>Hi ${it.email},</p>
				<p>The passkey "${it.passkeyName}" was ${it.change === "added" ? "added to" : "removed from"} your account.</p>
				<p>If this was you, there is nothing to do.</p>
				<p>If this wasn't you, someone may have access to your account. Change your password and review the passkeys on your account's security page as soon as possible.</p>
				<p>Best regards,<br>The Team</p>
			`,
    },
    translations: {
      fr: {
        email: {
          subject: (it) =>
            it.change === "added"
              ? "Une clé d'accès a été ajoutée à votre compte"
              : "Une clé d'accès a été retirée de votre compte",
          body: (it) => `
					<h1>${it.change === "added" ? "Clé d'accès ajoutée" : "Clé d'accès retirée"}</h1>
					<p>Bonjour,</p>
					<p>La clé d'accès « ${it.passkeyName} » a été ${it.change === "added" ? "ajoutée à" : "retirée de"} votre compte.</p>
					<p>Si c'était bien vous, vous n'avez rien à faire.</p>
					<p>Si ce n'était pas vous, quelqu'un a peut-être accès à votre compte. Changez votre mot de passe et vérifiez les clés d'accès de votre compte au plus vite.</p>
				`,
        },
      },
      ar: {
        email: {
          subject: (it) =>
            it.change === "added"
              ? "أُضيف مفتاح مرور إلى حسابك"
              : "أُزيل مفتاح مرور من حسابك",
          body: (it) => `
				<div dir="rtl" lang="ar">
				<h1>${it.change === "added" ? "أُضيف مفتاح مرور" : "أُزيل مفتاح مرور"}</h1>
				<p>مرحبًا،</p>
				<p>${it.change === "added" ? "أُضيف" : "أُزيل"} مفتاح المرور «${it.passkeyName}» ${it.change === "added" ? "إلى" : "من"} حسابك.</p>
				<p>إذا كنت أنت، فلا شيء عليك فعله.</p>
				<p>إذا لم تكن أنت، فقد يكون لدى شخص ما وصول إلى حسابك. غيّر كلمة المرور وراجع مفاتيح المرور في صفحة أمان حسابك في أقرب وقت ممكن.</p>
				</div>
			`,
        },
      },
      nl: {
        email: {
          subject: (it) =>
            it.change === "added"
              ? "Er is een passkey aan uw account toegevoegd"
              : "Er is een passkey van uw account verwijderd",
          body: (it) => `
				<h1>${it.change === "added" ? "Passkey toegevoegd" : "Passkey verwijderd"}</h1>
				<p>Hallo,</p>
				<p>De passkey "${it.passkeyName}" is ${it.change === "added" ? "toegevoegd aan" : "verwijderd van"} uw account.</p>
				<p>Was u het? Dan hoeft u niets te doen.</p>
				<p>Was u het niet? Dan heeft iemand mogelijk toegang tot uw account. Wijzig uw wachtwoord en controleer zo snel mogelijk de passkeys op de beveiligingspagina van uw account.</p>
			`,
        },
      },
    },
    schema: z.object({
      email: z.string().meta({ format: "email" }),
      change: z.enum(["added", "removed"]),
      passkeyName: z.string(),
    }),
  });

  /**
   * The code that confirms adding or removing a passkey in place of the
   * passkey the user lost, for realms whose `signIn` lists `"code"`.
   */
  public readonly passkeyProofCode = $notification({
    category: "security",
    description:
      "Email sent with a one-time code when a user confirms a passkey change without the passkey they lost.",
    critical: true,
    sensitive: true,
    email: {
      subject: "Your code to change your passkeys",
      body: (it) => `
				<h1>Confirm a passkey change</h1>
				<p>Use the code below to add or remove a passkey on your account:</p>
				<p style="margin: 30px 0; text-align: center;">
					<span class="alepha-email-code" style="font-size: 32px; font-weight: bold; letter-spacing: 8px; font-family: monospace; background-color: #f5f5f5; color: #18181b; padding: 16px 24px; border-radius: 8px; display: inline-block;" dir="ltr">
						${it.code}
					</span>
				</p>
				<p>This code will expire in ${it.expiresInMinutes} minutes.</p>
				<p>If you did not ask for it, do not share this code: someone may be using a session of yours. Sign out of your other devices from your account's security page.</p>
			`,
    },
    translations: {
      fr: {
        email: {
          subject: "Votre code pour modifier vos clés d'accès",
          body: (it) => `
				<h1>Confirmez un changement de clé d'accès</h1>
				<p>Utilisez le code ci-dessous pour ajouter ou retirer une clé d'accès de votre compte :</p>
				<p style="margin: 30px 0; text-align: center;">
					<span class="alepha-email-code" style="font-size: 32px; font-weight: bold; letter-spacing: 8px; font-family: monospace; background-color: #f5f5f5; color: #18181b; padding: 16px 24px; border-radius: 8px; display: inline-block;" dir="ltr">
						${it.code}
					</span>
				</p>
				<p>Ce code expire dans ${it.expiresInMinutes} minutes.</p>
				<p>Si vous ne l'avez pas demandé, ne le communiquez à personne : quelqu'un utilise peut-être une de vos sessions. Déconnectez vos autres appareils depuis la page de sécurité de votre compte.</p>
			`,
        },
      },
      ar: {
        email: {
          subject: "رمز تغيير مفاتيح المرور الخاصة بك",
          body: (it) => `
				<div dir="rtl" lang="ar">
				<h1>تأكيد تغيير مفتاح المرور</h1>
				<p>استخدم الرمز أدناه لإضافة مفتاح مرور إلى حسابك أو إزالته منه:</p>
				<p style="margin: 30px 0; text-align: center;">
					<span class="alepha-email-code" style="font-size: 32px; font-weight: bold; letter-spacing: 8px; font-family: monospace; background-color: #f5f5f5; color: #18181b; padding: 16px 24px; border-radius: 8px; display: inline-block;" dir="ltr">
						${it.code}
					</span>
				</p>
				<p>تنتهي صلاحية هذا الرمز خلال ${it.expiresInMinutes} دقيقة.</p>
				<p>إذا لم تطلبه، فلا تشاركه مع أحد: فقد يكون شخص ما يستخدم إحدى جلساتك. سجّل الخروج من أجهزتك الأخرى من صفحة أمان حسابك.</p>
				</div>
			`,
        },
      },
      nl: {
        email: {
          subject: "Uw code om uw passkeys te wijzigen",
          body: (it) => `
				<h1>Bevestig een wijziging van uw passkeys</h1>
				<p>Gebruik de onderstaande code om een passkey aan uw account toe te voegen of ervan te verwijderen:</p>
				<p style="margin: 30px 0; text-align: center;">
					<span class="alepha-email-code" style="font-size: 32px; font-weight: bold; letter-spacing: 8px; font-family: monospace; background-color: #f5f5f5; color: #18181b; padding: 16px 24px; border-radius: 8px; display: inline-block;" dir="ltr">
						${it.code}
					</span>
				</p>
				<p>Deze code verloopt over ${it.expiresInMinutes} minuten.</p>
				<p>Hebt u hier niet om gevraagd? Deel deze code dan met niemand: iemand gebruikt mogelijk een van uw sessies. Meld uw andere apparaten af op de beveiligingspagina van uw account.</p>
			`,
        },
      },
    },
    schema: z.object({
      email: z.string().meta({ format: "email" }),
      code: z.string(),
      expiresInMinutes: z.number(),
    }),
  });

  public readonly emailVerificationLink = $notification({
    category: "security",
    description:
      "Email sent to users with a link to verify their email address.",
    critical: true,
    sensitive: true,
    email: {
      subject: "Verify your email address",
      body: (it) => `
			<h1>Verify Your Email Address</h1>
			<p>Hi ${it.email},</p>
			<p>Thanks for signing up! Click the button below to verify your email address:</p>
			<p style="margin: 30px 0;">
				<a href="${it.verifyUrl}" class="alepha-email-cta" style="background-color: #28a745; color: white; padding: 12px 24px; text-decoration: none; border-radius: 4px; display: inline-block;">
					Verify Email
				</a>
			</p>
			<p>Or copy and paste this link into your browser:</p>
			<p class="alepha-email-muted" style="word-break: break-all; color: #666;">${it.verifyUrl}</p>
			<p>This link will expire in ${it.expiresInMinutes} minutes.</p>
			<p>If you did not create an account, please ignore this email.</p>
			<p>Best regards,<br>The Team</p>
		`,
    },
    translations: {
      fr: {
        email: {
          subject: "Vérifiez votre adresse e-mail",
          body: (it) => `
				<h1>Vérifiez votre adresse e-mail</h1>
				<p>Bonjour,</p>
				<p>Merci de votre inscription ! Cliquez sur le bouton ci-dessous pour vérifier votre adresse e-mail :</p>
				<p style="margin: 30px 0;">
					<a href="${it.verifyUrl}" class="alepha-email-cta" style="background-color: #28a745; color: white; padding: 12px 24px; text-decoration: none; border-radius: 4px; display: inline-block;">
						Vérifier l'adresse
					</a>
				</p>
				<p>Ou copiez ce lien dans votre navigateur :</p>
				<p class="alepha-email-muted" style="word-break: break-all; color: #666;" dir="ltr">${it.verifyUrl}</p>
				<p>Ce lien expire dans ${it.expiresInMinutes} minutes.</p>
				<p>Si vous n'avez pas créé de compte, ignorez cet e-mail.</p>
			`,
        },
      },
      ar: {
        email: {
          subject: "تحقق من عنوان بريدك الإلكتروني",
          body: (it) => `
				<div dir="rtl" lang="ar">
				<h1>تحقق من عنوان بريدك الإلكتروني</h1>
				<p>مرحبًا،</p>
				<p>شكرًا لتسجيلك! انقر على الزر أدناه للتحقق من عنوان بريدك الإلكتروني:</p>
				<p style="margin: 30px 0;">
					<a href="${it.verifyUrl}" class="alepha-email-cta" style="background-color: #28a745; color: white; padding: 12px 24px; text-decoration: none; border-radius: 4px; display: inline-block;">
						تحقق من العنوان
					</a>
				</p>
				<p>أو انسخ هذا الرابط والصقه في متصفحك:</p>
				<p class="alepha-email-muted" style="word-break: break-all; color: #666;" dir="ltr">${it.verifyUrl}</p>
				<p>تنتهي صلاحية هذا الرابط خلال ${it.expiresInMinutes} دقيقة.</p>
				<p>إذا لم تنشئ حسابًا، يُرجى تجاهل هذه الرسالة.</p>
				</div>
			`,
        },
      },
      nl: {
        email: {
          subject: "Bevestig uw e-mailadres",
          body: (it) => `
				<h1>Bevestig uw e-mailadres</h1>
				<p>Hallo,</p>
				<p>Bedankt voor uw registratie! Klik op de knop hieronder om uw e-mailadres te bevestigen:</p>
				<p style="margin: 30px 0;">
					<a href="${it.verifyUrl}" class="alepha-email-cta" style="background-color: #28a745; color: white; padding: 12px 24px; text-decoration: none; border-radius: 4px; display: inline-block;">
						E-mailadres bevestigen
					</a>
				</p>
				<p>Of kopieer deze link en plak hem in uw browser:</p>
				<p class="alepha-email-muted" style="word-break: break-all; color: #666;" dir="ltr">${it.verifyUrl}</p>
				<p>Deze link verloopt over ${it.expiresInMinutes} minuten.</p>
				<p>Heeft u geen account aangemaakt? Negeer dan deze e-mail.</p>
			`,
        },
      },
    },
    schema: z.object({
      email: z.string().meta({ format: "email" }),
      verifyUrl: z.string(),
      expiresInMinutes: z.number(),
    }),
  });
}
