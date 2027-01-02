plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.hilt)
    alias(libs.plugins.ksp)
    id("com.google.gms.google-services")
}

android {
    namespace = "com.kreativekoala.summaryai"
    compileSdk = 36

    signingConfigs {
        create("release") {
            // Credentials live outside the repo, in ~/.gradle/gradle.properties:
            // ANDROID_UPLOAD_STORE_FILE, ANDROID_UPLOAD_STORE_PASSWORD, ANDROID_UPLOAD_KEY_ALIAS, ANDROID_UPLOAD_KEY_PASSWORD
            val uploadStore = providers.gradleProperty("ANDROID_UPLOAD_STORE_FILE").orNull
            if (uploadStore != null) {
                storeFile = file(uploadStore)
                storePassword = providers.gradleProperty("ANDROID_UPLOAD_STORE_PASSWORD").get()
                keyAlias = providers.gradleProperty("ANDROID_UPLOAD_KEY_ALIAS").get()
                keyPassword = providers.gradleProperty("ANDROID_UPLOAD_KEY_PASSWORD").get()
            } else if (gradle.startParameter.taskNames.any { it.contains("Release", ignoreCase = true) }) {
                throw GradleException("Release signing needs ANDROID_UPLOAD_* in ~/.gradle/gradle.properties (see build.gradle.kts).")
            }
        }
    }

    defaultConfig {
        applicationId = "com.kreativekoala.meetingmind"
        minSdk = 26
        targetSdk = 36
        versionCode = 108
        versionName = "1.7.55"
        // Exit and check-in questions (feedback/ExitFeedback.kt): the per-app key for the lifecycle server. Blank = nothing is sent.
        // Release: ORG_GRADLE_PROJECT_exitFeedbackKey="$(security find-generic-password -s LIFECYCLE_KEY_MEETINGMIND -a app-lifecycle -w)"
        buildConfigField("String", "EXIT_FEEDBACK_KEY", "\"${(project.findProperty("exitFeedbackKey") as String?) ?: ""}\"")

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        vectorDrawables {
            useSupportLibrary = true
        }

        // Build config fields
        buildConfigField("String", "SUPABASE_URL", "\"https://mlofjzlmncgnhxbiuemf.supabase.co\"")
        // Supabase publishable key (sb_publishable_..., public by design; not a JWT). The legacy anon JWT is
        // being retired, so the build refuses anything that is not a publishable key. Override with
        // -PSUPABASE_PUBLISHABLE_KEY=... if the key is ever rotated.
        val supabasePublishableKey = providers.gradleProperty("SUPABASE_PUBLISHABLE_KEY").orNull
            ?: "sb_publishable_z2oPrlsfqmjKzPHrXCyPxg_f7rOs8QJ"
        require(supabasePublishableKey.startsWith("sb_publishable_")) {
            "SUPABASE_PUBLISHABLE_KEY must be a Supabase publishable key (sb_publishable_...), not a legacy JWT."
        }
        buildConfigField("String", "SUPABASE_PUBLISHABLE_KEY", "\"$supabasePublishableKey\"")
        buildConfigField("String", "API_BASE_URL", "\"https://summary-ai-backend.fly.dev\"")
        // Hands-free actions (spoken action items and debrief). Off unless the build is made with -PvoiceActions=true;
        // the server must also have the feature switched on for the account before any entry point is shown.
        val voiceActions = providers.gradleProperty("voiceActions").orNull?.lowercase() == "true"
        buildConfigField("boolean", "VOICE_ACTIONS_ENABLED", voiceActions.toString())
        // Install label and language fields on the activation steps (docs/FUNNEL_BY_LANGUAGE.md). Off unless the build is made with
        // -PfunnelFields=true; the backend must also have ACTIVATION_FUNNEL_FIELDS_ENABLED=true, or the extra fields are stored as sent.
        val funnelFields = providers.gradleProperty("funnelFields").orNull?.lowercase() == "true"
        buildConfigField("boolean", "FUNNEL_FIELDS_ENABLED", funnelFields.toString())
        // Google OAuth Web Client ID (from Google Cloud Console)
        buildConfigField("String", "GOOGLE_WEB_CLIENT_ID", "\"753424767416-54viqmpd45g10oohm7vug13o8tdhb8qp.apps.googleusercontent.com\"")
    }

    buildTypes {
        debug {
            isDebuggable = true
            // Use production backend for debug builds (comment out and use local for dev)
            // buildConfigField("String", "API_BASE_URL", "\"http://10.0.2.2:8080\"")
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            signingConfig = signingConfigs.getByName("release")
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    testOptions {
        // JVM unit tests call code that logs with android.util.Log
        unitTests.isReturnDefaultValues = true
        // Robolectric screen tests (screen geometry, bad states) read the app's real resources and themes.
        unitTests.isIncludeAndroidResources = true
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    lint {
        // Disable lint checks that have issues with Twilio SDK
        disable += listOf("MissingClass", "Instantiatable")
        // lifecycle 2.9 (pulled in by navigation-compose 2.9.8) ships a NullSafeMutableLiveData detector that crashes AGP 8.7's
        // lint (IncompatibleClassChangeError on KaCallableMemberCall). The app has no MutableLiveData, so the check finds nothing.
        disable += "NullSafeMutableLiveData"
        // Don't abort on warnings
        warningsAsErrors = false
        // lintDebug already stopped on 14 MissingTranslation errors (strings not yet translated in every locale), so it
        // could never gate anything. It now reports instead of aborting; :app:checkNoRawHttpText enforces the new rule.
        abortOnError = false
        // RatingKit-Android :lint-checks: "HTTP 500" / "HTTP $code" text in the UI is an error here, not a warning, and
        // :app:checkNoRawHttpText (part of `check`) fails the build when lint reports one.
        error += "RawHttpTextInUi"
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
        // Enable 16 KB page size support for newer devices (required by Play Store)
        jniLibs {
            useLegacyPackaging = false
        }
    }

    // Keep every language in the bundle so the in-app language picker (and the Android 13+ per-app language setting) can
    // switch to a language other than the phone's languages without falling back to English. With language splits on,
    // Play delivers only the phone's languages.
    bundle {
        language {
            enableSplit = false
        }
    }

    // Experimental flags for 16 KB page alignment
    @Suppress("UnstableApiUsage")
    experimentalProperties["android.experimental.enableNative16KAlignment"] = true
}

dependencies {
    // UserSignalKit: the exit and check-in questions (feedback/ExitFeedback.kt)
    implementation(project(":usersignal"))
    // Core Android
    implementation(libs.androidx.core.ktx)
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.lifecycle.process)
    implementation(libs.androidx.activity.compose)

    // Compose
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.ui)
    implementation(libs.androidx.ui.graphics)
    implementation(libs.androidx.ui.tooling.preview)
    implementation(libs.androidx.material3)
    implementation(libs.androidx.material.icons.extended)
    implementation(libs.androidx.navigation.compose)
    debugImplementation(libs.androidx.ui.tooling)

    // RatingKit-Android bad-state kit: lint rules (UnguardedStartActivity, RawHttpTextInUi, ExceptionMessageInUi,
    // SilentCatchInTapHandler) and the BadStateMatrix test helpers.
    lintChecks(project(":lint-checks"))
    testImplementation(project(":badstate-testing"))

    // Unit tests
    testImplementation("junit:junit:4.13.2")
    // JVM Compose screen tests under Robolectric: screen geometry (system bars, dark, German, 1.3x font) and bad states.
    testImplementation("org.robolectric:robolectric:4.14.1")
    testImplementation(platform(libs.androidx.compose.bom))
    testImplementation("androidx.compose.ui:ui-test-junit4")
    // Screen geometry kit (RatingKit-Android/screengeometry): fails on a tappable or text under a system bar, or clipped text.
    testImplementation(project(":screengeometry"))
    // createComposeRule needs ComponentActivity in the debug manifest.
    debugImplementation("androidx.compose.ui:ui-test-manifest")
    testImplementation("com.squareup.okhttp3:mockwebserver:5.0.0-alpha.14")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.9.0")

    // Hilt
    implementation(libs.hilt.android)
    ksp(libs.hilt.compiler)
    implementation(libs.hilt.navigation.compose)

    // Networking
    implementation(libs.retrofit)
    implementation(libs.retrofit.converter.gson)
    implementation(libs.okhttp)
    implementation(libs.okhttp.logging)

    // Coroutines
    implementation(libs.kotlinx.coroutines.android)

    // DataStore
    implementation(libs.datastore.preferences)

    // Security
    implementation(libs.security.crypto)

    // Media3 / ExoPlayer
    implementation(libs.media3.exoplayer)
    implementation(libs.media3.ui)
    implementation(libs.media3.session)

    // Google Sign-In
    implementation(libs.play.services.auth)

    // Play Billing
    implementation("com.android.billingclient:billing-ktx:8.0.0")

    // Supabase
    implementation(libs.supabase.gotrue)
    implementation(libs.supabase.postgrest)
    implementation(libs.ktor.client.android)

    // Image Loading
    implementation(libs.coil.compose)

    // Accompanist
    implementation(libs.accompanist.permissions)
    implementation(libs.accompanist.systemuicontroller)

    // Twilio Voice SDK (VoIP calling)
    implementation(libs.twilio.voice)

    // Firebase Analytics (for Google Ads conversion tracking)
    implementation(platform("com.google.firebase:firebase-bom:33.7.0"))
    implementation("com.google.firebase:firebase-analytics")
    // Meeting-bot pushes ("let your bot in"): push/MeetingMindMessagingService.kt
    implementation("com.google.firebase:firebase-messaging")
    // Play install referrer (utm_* capture). Already on the classpath transitively via the Facebook SDK (1.0);
    // declared so the version is ours. ~20 KB, Google-published.
    implementation("com.android.installreferrer:installreferrer:2.2")

    // TikTok Events SDK (install attribution & event tracking)
    implementation("com.github.tiktok:tiktok-business-android-sdk:1.6.0")

    // Facebook SDK
    implementation("com.facebook.android:facebook-android-sdk:17.0.2")

    // PaywallKit
    implementation(project(":paywallkit"))
    implementation(project(":crosspromokit"))

    // RatingKit (Play In-App Review wrapper)
    implementation(project(":ratingkit"))
    implementation(project(":whatsnew"))
    implementation(project(":update"))
    implementation(project(":enjoy"))
    implementation(project(":notices")) // fix notices: "we're fixing a problem you ran into" card (off until the Worker serves notices)
}

// A release bundle without the exit-feedback key would ship the questions switched off: refuse to build it.
val exitFeedbackKeyForRelease = (project.findProperty("exitFeedbackKey") as String?).orEmpty()
tasks.matching { it.name == "bundleRelease" }.configureEach {
    doFirst {
        if (exitFeedbackKeyForRelease.isBlank()) throw GradleException("exitFeedbackKey is not set (Keychain LIFECYCLE_KEY_MEETINGMIND, account app-lifecycle)")
    }
}

// Fails when lintDebug reports RawHttpTextInUi (raw "HTTP <code>" text shown to the user). Lint's other findings stay
// warnings, so this rule is enforced on its own. Run: ./gradlew :app:checkNoRawHttpText
val checkNoRawHttpText by tasks.registering {
    group = "verification"
    description = "Fails if lint found raw HTTP status text in the UI (RawHttpTextInUi)."
    dependsOn("lintDebug")
    val report = layout.buildDirectory.file("reports/lint-results-debug.xml")
    doLast {
        val file = report.get().asFile
        if (!file.exists()) throw GradleException("lint report missing: ${file.path}")
        val hits = Regex("id=\"RawHttpTextInUi\"").findAll(file.readText()).count()
        if (hits > 0) throw GradleException("RawHttpTextInUi: $hits place(s) show raw HTTP text to users. See ${file.path}")
        logger.lifecycle("RawHttpTextInUi: 0 findings")
    }
}
tasks.named("check") { dependsOn(checkNoRawHttpText) }
