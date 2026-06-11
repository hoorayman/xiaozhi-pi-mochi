// Auto-generated index of all cute faces
#pragma once

#include "neutral.h"
#include "happy.h"
#include "loving.h"
#include "angry.h"
#include "sad.h"
#include "sleepy.h"
#include "confused.h"
#include "proud.h"

#include <string.h>

struct CuteFaceInfo {
  const char* name;
  const uint8_t (*frames)[128 * 64 / 8];
  const uint16_t* delays;
  int frame_count;
  int bytes_per_frame;
};

inline static const CuteFaceInfo kCuteFaces[] = {
  { "neutral", (const uint8_t(*)[1024])cute_face_neutral_frames, cute_face_neutral_delays, CUTE_FACE_NEUTRAL_FRAMES, CUTE_FACE_NEUTRAL_BYTES_PER_FRAME },
  { "happy", (const uint8_t(*)[1024])cute_face_happy_frames, cute_face_happy_delays, CUTE_FACE_HAPPY_FRAMES, CUTE_FACE_HAPPY_BYTES_PER_FRAME },
  { "loving", (const uint8_t(*)[1024])cute_face_loving_frames, cute_face_loving_delays, CUTE_FACE_LOVING_FRAMES, CUTE_FACE_LOVING_BYTES_PER_FRAME },
  { "angry", (const uint8_t(*)[1024])cute_face_angry_frames, cute_face_angry_delays, CUTE_FACE_ANGRY_FRAMES, CUTE_FACE_ANGRY_BYTES_PER_FRAME },
  { "sad", (const uint8_t(*)[1024])cute_face_sad_frames, cute_face_sad_delays, CUTE_FACE_SAD_FRAMES, CUTE_FACE_SAD_BYTES_PER_FRAME },
  { "sleepy", (const uint8_t(*)[1024])cute_face_sleepy_frames, cute_face_sleepy_delays, CUTE_FACE_SLEEPY_FRAMES, CUTE_FACE_SLEEPY_BYTES_PER_FRAME },
  { "confused", (const uint8_t(*)[1024])cute_face_confused_frames, cute_face_confused_delays, CUTE_FACE_CONFUSED_FRAMES, CUTE_FACE_CONFUSED_BYTES_PER_FRAME },
  { "proud", (const uint8_t(*)[1024])cute_face_proud_frames, cute_face_proud_delays, CUTE_FACE_PROUD_FRAMES, CUTE_FACE_PROUD_BYTES_PER_FRAME },
};

inline static const int kCuteFaceCount = 8;

inline static const CuteFaceInfo* FindCuteFace(const char* emotion) {
  for (int i = 0; i < kCuteFaceCount; i++) {
    if (strcmp(kCuteFaces[i].name, emotion) == 0) {
      return &kCuteFaces[i];
    }
  }
  return nullptr;
}
