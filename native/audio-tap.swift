// Captura el sonido de la Mac para "Escuchar aquí" (Core Audio tap, macOS 14.4 o posterior).
// Mientras captura, la Mac se queda en silencio. Escribe paquetes en la salida estándar:
//   u32 tamaño · f64 muestras por segundo · PCM de 16 bits estéreo intercalado (little endian)
// Termina cuando se cierra la entrada estándar. Códigos de salida: 0 normal, 1 error (el motivo va
// por la salida de errores), 75 cambió la salida de sonido y hay que volver a empezar.
import CoreAudio
import Foundation

func fail(_ m: String) -> Never { FileHandle.standardError.write(Data(m.utf8)); exit(1) }
func check(_ s: OSStatus, _ what: String) { if s != noErr { fail("\(what) (\(s))") } }
signal(SIGPIPE, SIG_IGN)

func address(_ sel: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
  AudioObjectPropertyAddress(mSelector: sel, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
}
func get<T>(_ id: AudioObjectID, _ sel: AudioObjectPropertySelector, _ initial: T, _ what: String) -> T {
  var a = address(sel)
  var v = initial
  var size = UInt32(MemoryLayout<T>.size)
  check(withUnsafeMutablePointer(to: &v) { AudioObjectGetPropertyData(id, &a, 0, nil, &size, $0) }, what)
  return v
}

let system = AudioObjectID(kAudioObjectSystemObject)
let desc = CATapDescription(stereoGlobalTapButExcludeProcesses: [])
desc.uuid = UUID()
desc.isPrivate = true
desc.muteBehavior = .mutedWhenTapped
var tap = AudioObjectID(kAudioObjectUnknown)
check(AudioHardwareCreateProcessTap(desc, &tap), "crear captura")
let output = get(system, kAudioHardwarePropertyDefaultOutputDevice, AudioObjectID(0), "salida de sonido")
let uid = get(output, kAudioDevicePropertyDeviceUID, "" as CFString, "identificar la salida") as String
let config: [String: Any] = [
  kAudioAggregateDeviceNameKey: "ControlDeck", kAudioAggregateDeviceUIDKey: UUID().uuidString,
  kAudioAggregateDeviceMainSubDeviceKey: uid, kAudioAggregateDeviceIsPrivateKey: true, kAudioAggregateDeviceIsStackedKey: false,
  kAudioAggregateDeviceTapAutoStartKey: true, kAudioAggregateDeviceSubDeviceListKey: [[kAudioSubDeviceUIDKey: uid]],
  kAudioAggregateDeviceTapListKey: [[kAudioSubTapDriftCompensationKey: true, kAudioSubTapUIDKey: desc.uuid.uuidString]],
]
var device = AudioObjectID(0)
check(AudioHardwareCreateAggregateDevice(config as CFDictionary, &device), "crear dispositivo")
let rate = get(device, kAudioDevicePropertyNominalSampleRate, Float64(0), "frecuencia")
var procID: AudioDeviceIOProcID?

func stop(_ code: Int32) -> Never {
  if let p = procID { AudioDeviceStop(device, p); AudioDeviceDestroyIOProcID(device, p) }
  AudioHardwareDestroyAggregateDevice(device)
  AudioHardwareDestroyProcessTap(tap)
  exit(code)
}

let queue = DispatchQueue(label: "captura", qos: .userInteractive)
check(AudioDeviceCreateIOProcIDWithBlock(&procID, device, queue) { _, input, _, _, _ in
  let list = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: input))
  // La captura es la última entrada: antes van las del propio dispositivo, si tiene.
  guard let b = list.last, let raw = b.mData, b.mNumberChannels == 2 else { return }
  let n = Int(b.mDataByteSize) / 4
  let src = raw.assumingMemoryBound(to: Float32.self)
  var out = Data(capacity: 12 + n * 2)
  var len = UInt32(8 + n * 2)
  var hz = rate
  withUnsafeBytes(of: &len) { out.append(contentsOf: $0) }
  withUnsafeBytes(of: &hz) { out.append(contentsOf: $0) }
  for i in 0..<n { var s = Int16(max(-1, min(1, src[i])) * 32767); withUnsafeBytes(of: &s) { out.append(contentsOf: $0) } }
  out.withUnsafeBytes { p in
    var sent = 0
    while sent < p.count {
      let r = write(1, p.baseAddress! + sent, p.count - sent)
      if r <= 0 { DispatchQueue.main.async { stop(0) }; return }
      sent += r
    }
  }
}, "crear lectura")
check(AudioDeviceStart(device, procID), "empezar")

// Al cambiar de bocinas a audífonos (o al revés) la captura se rehace sobre la salida nueva.
var changed = address(kAudioHardwarePropertyDefaultOutputDevice)
AudioObjectAddPropertyListenerBlock(system, &changed, DispatchQueue.main) { _, _ in stop(75) }

Thread { var c: UInt8 = 0; while read(0, &c, 1) > 0 {}; DispatchQueue.main.async { stop(0) } }.start()
dispatchMain()
