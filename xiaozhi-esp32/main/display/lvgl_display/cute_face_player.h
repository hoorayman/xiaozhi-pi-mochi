#pragma once

#include "cute_faces/cute_faces.h"

#include <lvgl.h>

#include <cstdint>
#include <cstring>

class CuteFacePlayer {
public:
    CuteFacePlayer(lv_obj_t* parent, int width, int height);
    ~CuteFacePlayer();

    bool Play(const char* emotion);
    void Stop();
    bool IsPlaying() const { return is_playing_; }

private:
    static void TimerCallback(lv_timer_t* timer);
    void ShowNextFrame();

    lv_obj_t* canvas_ = nullptr;
    lv_timer_t* timer_ = nullptr;

    const CuteFaceInfo* current_anim_ = nullptr;
    int current_frame_ = 0;
    bool is_playing_ = false;

    int width_;
    int height_;
};
