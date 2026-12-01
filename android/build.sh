set -e
# نیاز دارد: متغیرهای KEYSTORE (مسیر فایل key.jks) و KEYSTORE_PASS
export JAVA_TOOL_OPTIONS=
cd "$(dirname "$0")"
B=build; rm -rf $B; mkdir -p $B/gen $B/classes $B/apk/assets
SDK=/usr/lib/android-sdk/platforms/android-23/android.jar
cp -r web $B/apk/assets/www
aapt package -f -m -J $B/gen -M AndroidManifest.xml -S res -I $SDK -F $B/base.apk -A $B/apk/assets
javac -source 8 -target 8 -nowarn -Xlint:-options -bootclasspath $SDK -cp $SDK -d $B/classes $B/gen/ir/almas8/sakhteman/R.java src/ir/almas8/sakhteman/MainActivity.java
dalvik-exchange --dex --min-sdk-version=24 --output=$B/classes.dex $B/classes
cd $B && cp base.apk unsigned.apk && aapt add -f unsigned.apk classes.dex >/dev/null
zipalign -f -p 4 unsigned.apk aligned.apk
apksigner sign --ks "$KEYSTORE" --ks-pass env:KEYSTORE_PASS --key-pass env:KEYSTORE_PASS --out Sakhteman.apk aligned.apk
apksigner verify Sakhteman.apk && echo VERIFIED
unzip -l Sakhteman.apk | grep -E "dex|www/" 
