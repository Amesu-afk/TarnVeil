package ru.tarnveil.app;

import android.app.Activity;
import android.content.Context;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.List;

@CapacitorPlugin(name = "CallAudio")
public class CallAudioPlugin extends Plugin implements SensorEventListener {
    private AudioManager audioManager;
    private SensorManager sensorManager;
    private Sensor proximitySensor;
    private boolean callActive;
    private boolean nearEar;
    private int previousAudioMode = AudioManager.MODE_NORMAL;
    private int previousVolumeStream = AudioManager.USE_DEFAULT_STREAM_TYPE;
    private boolean previousSpeakerphone;
    private AudioFocusRequest callAudioFocusRequest;
    private boolean audioFocusHeld;
    private final AudioManager.OnAudioFocusChangeListener audioFocusChangeListener = focusChange -> {
        // The browser owns pause/resume. Voice focus keeps the Android route stable.
    };

    private final AudioDeviceCallback audioDeviceCallback = new AudioDeviceCallback() {
        @Override
        public void onAudioDevicesAdded(AudioDeviceInfo[] addedDevices) {
            routeCallAudio();
        }

        @Override
        public void onAudioDevicesRemoved(AudioDeviceInfo[] removedDevices) {
            routeCallAudio();
        }
    };

    @Override
    public void load() {
        audioManager = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        sensorManager = (SensorManager) getContext().getSystemService(Context.SENSOR_SERVICE);
        proximitySensor = sensorManager == null ? null : sensorManager.getDefaultSensor(Sensor.TYPE_PROXIMITY);
    }

    @PluginMethod
    public void start(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null || audioManager == null) {
            call.reject("Аудиосистема Android недоступна");
            return;
        }

        activity.runOnUiThread(() -> {
            if (!callActive) {
                previousAudioMode = audioManager.getMode();
                previousVolumeStream = activity.getVolumeControlStream();
                previousSpeakerphone = audioManager.isSpeakerphoneOn();
                callActive = true;
                nearEar = false;

                // WebRTC-звонок должен управлять разговорным потоком, иначе аппаратные
                // клавиши Android меняют громкость мультимедиа, а не собеседника.
                audioManager.setMode(AudioManager.MODE_IN_COMMUNICATION);
                activity.setVolumeControlStream(AudioManager.STREAM_VOICE_CALL);
                requestCallAudioFocus();

                audioManager.registerAudioDeviceCallback(
                    audioDeviceCallback,
                    new Handler(Looper.getMainLooper())
                );
                if (proximitySensor != null && sensorManager != null) {
                    sensorManager.registerListener(this, proximitySensor, SensorManager.SENSOR_DELAY_NORMAL);
                }
            }

            routeCallAudio();
            JSObject result = new JSObject();
            result.put("proximityAvailable", proximitySensor != null);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            stopCallAudio(activity);
            call.resolve();
        });
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        if (!callActive || event.sensor.getType() != Sensor.TYPE_PROXIMITY || event.values.length == 0) return;

        // У бинарных датчиков «далеко» равно maximumRange, «близко» — меньше него.
        boolean nextNearEar = event.values[0] < event.sensor.getMaximumRange();
        if (nextNearEar == nearEar) return;
        nearEar = nextNearEar;
        routeCallAudio();
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {
        // Для бинарного датчика приближения точность не влияет на маршрутизацию.
    }

    private void routeCallAudio() {
        if (!callActive || audioManager == null) return;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            // Try every bidirectional headset in a deterministic order. Some
            // phones list A2DP before SCO even though A2DP cannot carry a call
            // microphone; choosing the first item used to fall back to speaker.
            if (applyExternalCommunicationDevice()) return;

            int preferredType = nearEar
                ? AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
                : AudioDeviceInfo.TYPE_BUILTIN_SPEAKER;
            AudioDeviceInfo preferred = findCommunicationDevice(preferredType);
            if (preferred == null && nearEar) {
                preferred = findCommunicationDevice(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER);
            }
            if (preferred != null) applyCommunicationDevice(preferred);
            return;
        }

        // До Android 12 setCommunicationDevice отсутствует: false отдаёт системе
        // разговорный динамик/гарнитуру, true — нижний громкий динамик.
        // A2DP is output-only on many devices and cannot safely stand in for
        // a voice-call headset. Treat only a communication-capable route as
        // external here, otherwise the phone can end up silent off-speaker.
        boolean speakerphone = !hasExternalCommunicationOutput() && !nearEar;
        if (audioManager.isSpeakerphoneOn() != speakerphone) {
            audioManager.setSpeakerphoneOn(speakerphone);
        }
    }

    // Смена маршрута пересоздаёт аудиотракт и сбрасывает аппаратный эходав, поэтому
    // повторно назначать уже активное устройство нельзя: колбэк устройств и датчик
    // приближения дёргают маршрутизацию по многу раз за звонок.
    private boolean applyCommunicationDevice(AudioDeviceInfo target) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return false;
        AudioDeviceInfo current = audioManager.getCommunicationDevice();
        if (current != null && current.getId() == target.getId()) return true;
        return audioManager.setCommunicationDevice(target);
    }

    private AudioDeviceInfo findCommunicationDevice(int type) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return null;
        List<AudioDeviceInfo> devices = audioManager.getAvailableCommunicationDevices();
        for (AudioDeviceInfo device : devices) {
            if (device.getType() == type) return device;
        }
        return null;
    }

    private boolean applyExternalCommunicationDevice() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return false;
        AudioDeviceInfo current = audioManager.getCommunicationDevice();
        if (current != null && isExternalCommunicationDevice(current.getType())) return true;

        int[] priority = {
            AudioDeviceInfo.TYPE_BLE_HEADSET,
            AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
            AudioDeviceInfo.TYPE_USB_HEADSET,
            AudioDeviceInfo.TYPE_WIRED_HEADSET,
            AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
            AudioDeviceInfo.TYPE_USB_DEVICE,
            AudioDeviceInfo.TYPE_USB_ACCESSORY,
            AudioDeviceInfo.TYPE_HEARING_AID,
        };
        List<AudioDeviceInfo> devices = audioManager.getAvailableCommunicationDevices();
        for (int type : priority) {
            for (AudioDeviceInfo device : devices) {
                if (device.getType() == type && applyCommunicationDevice(device)) return true;
            }
        }
        return false;
    }

    private boolean hasExternalCommunicationOutput() {
        for (AudioDeviceInfo device : audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
            if (isExternalCommunicationDevice(device.getType())) return true;
        }
        return false;
    }

    private boolean isExternalCommunicationDevice(int type) {
        return type == AudioDeviceInfo.TYPE_WIRED_HEADSET
            || type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES
            || type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
            || type == AudioDeviceInfo.TYPE_USB_DEVICE
            || type == AudioDeviceInfo.TYPE_USB_ACCESSORY
            || type == AudioDeviceInfo.TYPE_USB_HEADSET
            || type == AudioDeviceInfo.TYPE_HEARING_AID
            || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && type == AudioDeviceInfo.TYPE_BLE_HEADSET);
    }

    private void stopCallAudio(Activity activity) {
        if (!callActive || audioManager == null) return;
        callActive = false;
        nearEar = false;

        if (sensorManager != null) sensorManager.unregisterListener(this);
        audioManager.unregisterAudioDeviceCallback(audioDeviceCallback);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            audioManager.clearCommunicationDevice();
        } else {
            audioManager.setSpeakerphoneOn(previousSpeakerphone);
        }
        abandonCallAudioFocus();
        audioManager.setMode(previousAudioMode);
        activity.setVolumeControlStream(previousVolumeStream);
    }

    private void requestCallAudioFocus() {
        if (audioManager == null || audioFocusHeld) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            AudioAttributes attributes = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build();
            callAudioFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(attributes)
                .setOnAudioFocusChangeListener(audioFocusChangeListener)
                .build();
            audioFocusHeld = audioManager.requestAudioFocus(callAudioFocusRequest)
                == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
            return;
        }
        audioFocusHeld = audioManager.requestAudioFocus(
            audioFocusChangeListener,
            AudioManager.STREAM_VOICE_CALL,
            AudioManager.AUDIOFOCUS_GAIN
        ) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
    }

    private void abandonCallAudioFocus() {
        if (audioManager == null || !audioFocusHeld) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && callAudioFocusRequest != null) {
            audioManager.abandonAudioFocusRequest(callAudioFocusRequest);
        } else {
            audioManager.abandonAudioFocus(audioFocusChangeListener);
        }
        callAudioFocusRequest = null;
        audioFocusHeld = false;
    }

    @Override
    protected void handleOnDestroy() {
        Activity activity = getActivity();
        if (activity != null) stopCallAudio(activity);
        super.handleOnDestroy();
    }
}
