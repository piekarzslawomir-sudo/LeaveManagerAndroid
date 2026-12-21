plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("com.google.gms.google-services")
}
val firebaseEmulatorHost = (project.findProperty("firebaseEmulatorHost") as String?) ?: "10.0.2.2"
val releaseSigningValues = listOf(
    providers.environmentVariable("LEAVEMANAGER_KEYSTORE_PATH").orNull,
    providers.environmentVariable("LEAVEMANAGER_KEYSTORE_PASSWORD").orNull,
    providers.environmentVariable("LEAVEMANAGER_KEY_ALIAS").orNull,
    providers.environmentVariable("LEAVEMANAGER_KEY_PASSWORD").orNull
)
val hasAnyReleaseSigningValue = releaseSigningValues.any { !it.isNullOrBlank() }
val hasCompleteReleaseSigningValues = releaseSigningValues.all { !it.isNullOrBlank() }
if (hasAnyReleaseSigningValue && !hasCompleteReleaseSigningValues) {
    throw GradleException("Do podpisania release ustaw wszystkie zmienne LEAVEMANAGER_KEYSTORE_PATH, LEAVEMANAGER_KEYSTORE_PASSWORD, LEAVEMANAGER_KEY_ALIAS i LEAVEMANAGER_KEY_PASSWORD.")
}
if (hasCompleteReleaseSigningValues && !file(releaseSigningValues[0]!!).isFile) {
    throw GradleException("Nie znaleziono pliku keystore wskazanego przez LEAVEMANAGER_KEYSTORE_PATH.")
}

android {
    namespace = "pl.leavemanager.android"
    compileSdk = 35
    defaultConfig {
        applicationId = "pl.leavemanager.android"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"
        buildConfigField("String", "FIREBASE_EMULATOR_HOST", "\"$firebaseEmulatorHost\"")
    }
    signingConfigs {
        if (hasCompleteReleaseSigningValues) {
            create("release") {
                storeFile = file(releaseSigningValues[0]!!)
                storePassword = releaseSigningValues[1]
                keyAlias = releaseSigningValues[2]
                keyPassword = releaseSigningValues[3]
            }
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildTypes {
        getByName("release") {
            if (hasCompleteReleaseSigningValues) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
}
dependencies {
    implementation(platform("androidx.compose:compose-bom:2024.12.01"))
    implementation("androidx.activity:activity-compose:1.10.0")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.core:core-ktx:1.15.0")

    implementation(platform("com.google.firebase:firebase-bom:33.7.0"))
    implementation("com.google.firebase:firebase-auth")
    implementation("com.google.firebase:firebase-firestore")
    implementation("com.google.firebase:firebase-functions")
    implementation("com.google.firebase:firebase-messaging")

    debugImplementation("androidx.compose.ui:ui-tooling")
    testImplementation("junit:junit:4.13.2")
}
